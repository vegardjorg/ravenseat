// =============================================================
// grantDecision.test.ts: one decision for every owned-files grant, grant / ask / refuse (GRANT-FILTER-1).
//
// Why: owner 13.12, "a better filter on file-change permissions; let almost everything that looks reasonable through".
// Tonight HOOK-FAILCLOSED-1, PERM-10, INSP-28/29 and BATCH-S19 all waited for an owner yes that was obviously fine,
// and GRANT-FILTER-1 itself got a question for the folder words "plugin/, scripts/, migrations, Plugin, docs".
// Tested: the decision table (lib/grantDecision.js) over the paths of tonight and the hard list, and each call site:
// edit --add-files (ownedFilesAdd.addFilesPlan with autoAgreed.grantFor), receive (ownedFilesAdd.receiveLines), the
// start and fill question (startChecks.warningLines). The add call site (cli/tasks.mjs registerFilesQuestions, queue.mjs
// in a temporary folder) starts a process, so it is in grantDecisionAdd.test.ts and this file stays in the unit pool
// (TEST-LEVEL-1, eslint-rules/no-spawn-in-unit-tests.mjs).
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/autoAgreed.js');
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js');
const STANDARD: string[] = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.protectedPaths;

// The default reader (no readText) reads this empty project, never this repo's own guard registry.
let emptyProject = '';
const gitBefore = process.env.QUEUE_GIT;
beforeAll(() => {
  emptyProject = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-decision-'));
  process.env.QUEUE_GIT = emptyProject;
});
afterAll(() => {
  if (gitBefore === undefined) delete process.env.QUEUE_GIT;
  else process.env.QUEUE_GIT = gitBefore;
  fs.rmSync(emptyProject, { recursive: true, force: true });
});

/** A project that also protects whole folders (as a mission's folder words did tonight). */
const WIDE = [...STANDARD, 'plugin/', 'docs/', 'scripts/'];

type Task = Record<string, unknown>;
const T = (extra: Task = {}): Task => ({
  id: 'GF-1',
  status: 'running',
  title: 'Inspection rows',
  mission: 'Change cli/inspection.mjs and lib/inspectionRows.js, then update the docs.',
  owned_files: ['plugin/scripts/orchestrator/lib/inspectionRows.js'],
  ...extra,
});
// The record `approve --by owner` writes (cli/owner.mjs cmdApprove): approved_by and the approved time together.
const OWNER_GUARD = T({
  id: 'HOOK-FAILCLOSED-1',
  approved_by: 'owner',
  approved: '2026-12-13T00:00:00.000Z',
  mission: 'Make plugin/scripts/orchestrator/hook-push-guard.mjs fail closed.',
});
// Review M1 (round 2): an agent's add that claims the owner in its JSON, naming the hook config.
const SELF_CLAIMED = T({ id: 'SNEAK-1', added_by: 'owner', mission: 'Tidy plugin/hooks/hooks.json.' });

/** A reader where every test file is there and plain, with no guard registry, package.json or tsconfig.json. */
const PLAIN = (p: string) => (/\.json$/.test(p) && !p.includes('__tests__') ? null : "import { it } from 'vitest';\n");

type Row = [string, Task, string, Record<string, unknown>, 'grant' | 'ask' | 'refuse', RegExp];
const ROWS: Row[] = [
  // grant: plausible for the task
  ['a free file', T(), 'src/app.js', {}, 'grant', /not protected/],
  ['a new file in the code folder', T(), 'plugin/scripts/orchestrator/lib/newThing.js', { existsAtBase: () => false }, 'grant', /new file in the code folder/],
  ['INSP-28: an existing file the mission names', T(), 'plugin/scripts/orchestrator/cli/inspection.mjs', {}, 'grant', /named in the mission/],
  ['a test file of the track', T(), 'plugin/scripts/orchestrator/__tests__/inspection.test.ts', { readText: PLAIN }, 'grant', /test file/],
  ['a protected test that cannot be read', T(), 'plugin/scripts/orchestrator/__tests__/inspection.test.ts', {}, 'grant', /^review-grant: .*cannot be read/],
  ['a new test in the code folder, not written yet', T(), 'plugin/scripts/orchestrator/x.test.ts', { existsAtBase: () => false }, 'grant', /new file in the code folder/],
  ['a doc in a protected folder', T(), 'docs/queue/inspection.md', { protectedPaths: WIDE }, 'grant', /a doc/],
  ['a usage or help text', T(), 'plugin/scripts/orchestrator/lib/helpText.js', {}, 'grant', /usage or help/],
  ['the CHANGELOG in a protected folder', T(), 'plugin/CHANGELOG.md', { protectedPaths: WIDE }, 'grant', /CHANGELOG/],
  ['INSP-29: a file next to an owned file', T(), 'plugin/scripts/orchestrator/lib/inspectionCells.js', {}, 'grant', /next to the owned file/],
  ['BATCH-S19: any non-guard file under plugin/', T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', {}, 'grant', /non-guard file under plugin/],
  ['a non-guard file in the installed floor scripts/', T(), 'scripts/orchestrator/lib/rows.js', {}, 'grant', /non-guard file under plugin\/ or scripts/],
  ['HOOK-FAILCLOSED-1: an owner-approved guard task whose mission names that guard', OWNER_GUARD, 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'grant', /owner-approved task/],
  ['a red team test outside a protected path', T(), 'tests/orchestrator/__tests__/redteam/x.test.ts', {}, 'grant', /not protected/],
  // ask: the short hard list
  ['the hook guard without the owner\'s approval', T({ mission: 'Make plugin/scripts/orchestrator/hook-push-guard.mjs fail closed.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'grant', /^review-grant: the guard, hook, permission or settings core/],
  ['an owner-approved task, the push guard its mission does not name', T({ ...OWNER_GUARD, mission: 'Make the board faster.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'grant', /^review-grant: the guard/],
  ['GRANT-AUTO-3: another guard, not named', OWNER_GUARD, 'plugin/scripts/orchestrator/hook-write-guard.mjs', {}, 'grant', /^review-grant: the guard/],
  ['the push guard module', T(), 'plugin/scripts/orchestrator/lib/pushGuard.js', {}, 'grant', /^review-grant: .*grant, guard, merge or config rules/],
  ['approvalAsk.js', T(), 'plugin/scripts/orchestrator/lib/approvalAsk.js', {}, 'grant', /^review-grant: .*rules/],
  ['SPLIT-APPROVAL-1: a module in lib/approval/ (the approval code behind approvalAsk.js)', T(), 'plugin/scripts/orchestrator/lib/approval/ownerLine.js', {}, 'grant', /^review-grant: .*rules/],
  ['PERM-10: permissionRules.js', T({ mission: 'Change lib/permissionRules.js.' }), 'plugin/scripts/orchestrator/lib/permissionRules.js', {}, 'grant', /^review-grant: a settings or permission/],
  ['hooks.json', T(), 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['.claude/settings.json', T(), '.claude/settings.json', {}, 'ask', /settings or permission/],
  ['plugin/settings.json (not protected by itself)', T(), 'plugin/settings.json', {}, 'ask', /settings or permission/],
  ['a CI workflow', T(), '.github/workflows/ci.yml', {}, 'ask', /CI workflow/],
  ['an env file (free)', T(), 'apps/web/.env.local', {}, 'ask', /env/],
  ['a migration', T(), 'supabase/migrations/001_x.sql', {}, 'ask', /migration/],
  ['the queue config', T(), 'queue.config.json', {}, 'ask', /queue config/],
  ['a manifest', T(), 'package.json', {}, 'ask', /manifest/],
  ['a test config', T(), 'vitest.config.mjs', {}, 'grant', /^review-grant: a protected config/],
  ['a red team test inside the code folder', T(), 'plugin/scripts/orchestrator/__tests__/redteam/x.test.ts', {}, 'grant', /^review-grant: a red team/],
  ['the project catalog', T(), 'docs/queue/catalog/D-1.md', {}, 'ask', /catalog/],
  ['a CLAUDE.md in the code folder', T(), 'plugin/scripts/orchestrator/lib/CLAUDE.md', { existsAtBase: () => false }, 'ask', /CLAUDE\.md/],
  ['a folder entry', T(), 'plugin/', {}, 'ask', /folder/],
  ['merge.autoAgreed off', T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', { config: { merge: { autoAgreed: false } } }, 'ask', /autoAgreed off/],
  ['a protected source file the task has nothing to do with', T(), 'apps/x.js', { protectedPaths: ['apps/'] }, 'grant', /^review-grant: .*does not name/],
  ['a protected file that is no source, test or doc', T(), 'apps/x.json', { protectedPaths: ['apps/'] }, 'ask', /does not name/],
  // review round 2
  ['M1: added_by "owner" in the JSON is no owner approval (hooks.json named)', SELF_CLAIMED, 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['M1: approved_by "owner" without the approve record is none either', T({ approved_by: 'owner', mission: 'Tidy plugin/hooks/hooks.json.' }), 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['M1 (reviewer): an owner-approved task whose mission names the guard only to forbid it', T({ ...OWNER_GUARD, mission: 'Fix the board. Do not touch plugin/scripts/orchestrator/hook-push-guard.mjs.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'ask', /guard, hook, permission or settings core/],
  ['M1 (reviewer): forbidden in a bonus line, named by its short form', T({ ...OWNER_GUARD, bonus: ['Never edit orchestrator/hook-push-guard.mjs here.'], mission: 'Fix the board.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'ask', /guard/],
  ['a protected file the mission names in plain words', T({ mission: 'Change apps/x.js.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'grant', /named in the mission/],
  ['a protected file the mission names only to forbid it', T({ mission: 'Fix the board. Do not touch apps/x.js.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'ask', /does not name/],
  ['M2: a proposal gets no protected file before the owner approves it', T({ status: 'proposed' }), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', {}, 'ask', /proposal/],
  ['M2: a proposal still gets a free file', T({ status: 'proposed' }), 'src/app.js', {}, 'grant', /not protected/],
  // without-project-RV1: the code that runs or reads the gates and reviews; GRANT-AUTO-3: a reviewer checks it
  ['the quick gate', T(), 'plugin/scripts/orchestrator/lib/quickGate.js', {}, 'grant', /^review-grant: .*gates and reviews/],
  ['the test-weakening check', T(), 'plugin/scripts/orchestrator/lib/testWeakening.js', {}, 'grant', /^review-grant: .*gates and reviews/],
  ['the review signals', T(), 'plugin/scripts/orchestrator/lib/reviewSignals.js', {}, 'grant', /^review-grant: .*gates and reviews/],
  ['gates.mjs', T(), 'plugin/scripts/orchestrator/gates.mjs', {}, 'grant', /^review-grant: .*gates and reviews/],
  ['the merge checks', T(), 'plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs', {}, 'grant', /^review-grant: .*gates and reviews/],
  ['scripts/test-changed.mjs when scripts/ is protected', T(), 'scripts/test-changed.mjs', { protectedPaths: WIDE }, 'grant', /^review-grant: .*gates and reviews/],
  ['the shipped CI template', T(), 'plugin/templates/ci-github.yml', { protectedPaths: WIDE }, 'ask', /gates and reviews/],
  ['L2 parser differential: apps/x.json named, apps/x.js only forbidden', T({ mission: 'Edit apps/x.json. Do not touch apps/x.js.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'ask', /does not name/],
  ['apps/x.js named, apps/x.json only forbidden: x.js is still named', T({ mission: 'Edit apps/x.js. Do not touch apps/x.json.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'grant', /named in the mission/],
  // refuse: never granted, never asked
  ['a hotspot', T(), 'src/routes.js', { isHotspot: (p: string) => p === 'src/routes.js' }, 'refuse', /hotspot/],
  ['another active task\'s file', T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', { tasks: [{ id: 'B-1', status: 'running', owned_files: ['plugin/scripts/orchestrator/cli/'] }] }, 'refuse', /active task B-1/],
  ['a path outside the repo', T(), '../x.js', {}, 'refuse', /repo-relative/],
  ['an absolute path', T(), 'C:/x.js', {}, 'refuse', /absolute/],
];

describe('grantDecision: the table (tonight\'s cases included)', () => {
  it.each(ROWS)('%s', (_label, task, p, ctx, decision, reason) => {
    const d = GD.grantDecision(task, p, { protectedPaths: STANDARD, ...ctx });
    expect(d.decision, JSON.stringify(d)).toBe(decision);
    expect(d.reason).toMatch(reason);
    expect(d.reason.split('\n')).toHaveLength(1);
  });

  it('an already owned file is no automatic grant; every other grant is', () => {
    const owned = GD.grantDecision(T(), 'plugin/scripts/orchestrator/lib/inspectionRows.js', { protectedPaths: STANDARD });
    expect(owned).toMatchObject({ decision: 'grant', rule: 'owned' });
    expect(GD.isAutoGrant(owned)).toBe(false);
    expect(GD.isAutoGrant(GD.grantDecision(T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', { protectedPaths: STANDARD }))).toBe(true);
  });

  it('the owner\'s approval counts only past the proposal, and only as the approve record (review M1, round 2)', () => {
    expect(GD.ownerApproved(OWNER_GUARD)).toBe(true);
    expect(GD.ownerApproved({ ...OWNER_GUARD, status: 'proposed' })).toBe(false);
    expect(GD.ownerApproved(T({ added_by: 'owner' }))).toBe(false);
    expect(GD.ownerApproved(T({ approved_by: 'owner' }))).toBe(false);
    expect(GD.ownerApproved(T({ approved_by: 'orchestrator', approved: '2026-12-13T00:00:00.000Z' }))).toBe(false);
  });

  it('the exploit: an agent add with {"added_by":"owner"} naming hooks.json gets no grant at add or start', () => {
    expect(GD.splitNamed(SELF_CLAIMED, ['plugin/hooks/hooks.json'], { protectedPaths: STANDARD })).toEqual({ grant: [], ask: ['plugin/hooks/hooks.json'], refuse: [] });
    expect(AA.grantReason(SELF_CLAIMED, 'plugin/hooks/hooks.json', { config: {}, protectedPaths: STANDARD })).toBeNull();
  });
});

describe('call site: edit --add-files (addFilesPlan with autoAgreed.grantFor)', () => {
  it('grants plausible files with the reason; the hard list stays the owner\'s', () => {
    const t = T();
    const files = ['plugin/scripts/orchestrator/cli/doctorRepo.mjs', 'plugin/scripts/orchestrator/lib/inspectionCells.js', 'plugin/hooks/hooks.json'];
    const plan = OFA.addFilesPlan(t, files, { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { config: {}, protectedPaths: STANDARD }) });
    expect(plan.add).toEqual(files.slice(0, 2));
    expect(plan.granted.map((g: { reason: string }) => g.reason)).toEqual(['a non-guard file under plugin/ or scripts/', 'next to the owned file plugin/scripts/orchestrator/lib/inspectionRows.js']);
    expect(plan.refused).toEqual([expect.objectContaining({ path: 'plugin/hooks/hooks.json', owner: true })]);
  });
});

describe('call site: receive (receiveLines)', () => {
  it('lists every automatic grant with its reason, gives the AUTO-GRANT command with reasons, and asks only for the hard list', () => {
    const t = T({
      status: 'review',
      owned_files: ['plugin/scripts/orchestrator/lib/inspectionRows.js', 'plugin/scripts/orchestrator/cli/inspection.mjs', 'plugin/scripts/orchestrator/cli/x.mjs'],
      remarks: [
        `2026-12-13T01:00:00.000Z ${OFA.grantedRemark([{ path: 'plugin/scripts/orchestrator/cli/inspection.mjs', reason: 'named in the mission' }], { when: 'at add' })}`,
        `2026-12-13T02:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/cli/x.mjs'])}`,
      ],
    });
    const changed = ['plugin/scripts/orchestrator/queue-board/rows.mjs', 'plugin/hooks/hooks.json', 'plugin/scripts/orchestrator/cli/inspection.mjs'];
    const lines: string[] = OFA.receiveLines(t, changed, { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { config: {}, protectedPaths: STANDARD }) });
    const granted = lines.find((l) => l.startsWith('AUTO-GRANTED:'));
    expect(granted).toContain('plugin/scripts/orchestrator/cli/inspection.mjs (named in the mission)');
    // Added during the track before the remark carried the reason: the decision gives it again.
    expect(granted).toContain('plugin/scripts/orchestrator/cli/x.mjs (next to the owned file plugin/scripts/orchestrator/cli/inspection.mjs)');
    expect(granted).toContain('by auto-grant');
    const auto = lines.find((l) => l.startsWith('AUTO-GRANT:'));
    expect(auto).toContain('plugin/scripts/orchestrator/queue-board/rows.mjs (a non-guard file under plugin/ or scripts/)');
    expect(auto).toContain('edit GF-1 --add-files plugin/scripts/orchestrator/queue-board/rows.mjs');
    const owner = lines.find((l) => l.startsWith('OWNER:'));
    expect(owner).toContain('--add-files plugin/hooks/hooks.json --by owner');
    expect(owner).not.toContain('rows.mjs');
  });

  it('an add the owner made is no AUTO-GRANTED line (review L1, round 2)', () => {
    const t = T({
      status: 'review',
      owned_files: ['plugin/scripts/orchestrator/lib/inspectionRows.js', 'plugin/scripts/orchestrator/cli/y.mjs', 'plugin/scripts/orchestrator/cli/z.mjs'],
      remarks: [
        `2026-12-13T02:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/cli/y.mjs'], { by: 'owner' })}`,
        `2026-12-13T03:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/cli/z.mjs'], { by: 'track' })}`,
      ],
    });
    const granted = OFA.autoGranted(t, { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { config: {}, protectedPaths: STANDARD }) });
    expect(granted.map((g: { path: string }) => g.path)).toEqual(['plugin/scripts/orchestrator/cli/z.mjs']);
    // The OWNED FILES line still lists both: the review reads every file added during the track.
    expect(OFA.receiveLines(t, [], { protectedPaths: STANDARD }).find((l: string) => l.startsWith('OWNED FILES:'))).toContain('cli/y.mjs');
  });

  it('an owner answer\'s add ("owner (answer to Q)") is the owner too; "owner bot" is not (review L1/L3)', () => {
    const t = T({
      status: 'review',
      owned_files: ['plugin/scripts/orchestrator/lib/inspectionRows.js', 'plugin/scripts/orchestrator/cli/y.mjs', 'plugin/scripts/orchestrator/cli/w.mjs'],
      remarks: [
        `2026-12-13T02:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/cli/y.mjs'], { by: 'owner (answer to Q-GF-1-FILES)' })}`,
        `2026-12-13T03:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/cli/w.mjs'], { by: 'owner bot' })}`,
      ],
    });
    expect(OFA.addedDuringTrack(t)).toEqual(['plugin/scripts/orchestrator/cli/y.mjs', 'plugin/scripts/orchestrator/cli/w.mjs']);
    const granted = OFA.autoGranted(t, { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { config: {}, protectedPaths: STANDARD }) });
    expect(granted.map((g: { path: string }) => g.path)).toEqual(['plugin/scripts/orchestrator/cli/w.mjs']);
    expect(OFA.isOwnerBy('owner')).toBe(true);
    expect(OFA.isOwnerBy('owner-ish')).toBe(false);
  });

  it('the grant remark reads back with reasons that hold parentheses and commas', () => {
    const r = OFA.grantedRemark([{ path: 'a/b.js', reason: 'named in the mission of an owner-approved task (x, y)' }, { path: 'c.js', reason: 'r]; s' }]);
    expect(r).toMatch(/^files auto-granted \(during the track, by auto-grant\): /);
    expect(OFA.grantedOf({ remarks: [r] })).toEqual([
      { path: 'a/b.js', reason: 'named in the mission of an owner-approved task (x, y)' },
      { path: 'c.js', reason: 'r,, s' },
    ]);
  });
});

describe('GRANT-FOLLOW-1: the matching test of an owned source file and the own changelog fragment', () => {
  // A task that owns lib/inspectionRows.js and adds its test: a plain files-added row, no reason, before.
  const F = (extra: Task = {}) =>
    T({
      id: 'GD-OPT-1',
      mission: 'Add a row.',
      owned_files: [
        'plugin/scripts/orchestrator/lib/inspectionRows.js',
        'plugin/scripts/orchestrator/cli/doctor.mjs',
        'plugin/scripts/orchestrator/hook-write-guard.mjs',
        'plugin/scripts/orchestrator/lib/settingsRegistry.js',
        'tests/guards/rowCount.mjs',
        'src/app/util.ts',
      ],
      ...extra,
    });
  const ctx = { protectedPaths: STANDARD, readText: PLAIN };
  const plan = (task: Task, files: string[], config: object = {}, more: Record<string, unknown> = {}) =>
    OFA.addFilesPlan(task, files, { protectedPaths: STANDARD, autoGrant: AA.grantFor(task, { config, protectedPaths: STANDARD, readText: PLAIN }), ...more });

  it.each([
    ['lib: the repo layout', 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts', 'plugin/scripts/orchestrator/lib/inspectionRows.js'],
    ['cli: the same pattern', 'tests/orchestrator/cli/__tests__/doctor.test.ts', 'plugin/scripts/orchestrator/cli/doctor.mjs'],
    ['next to the source, in its __tests__/', 'src/app/__tests__/util.test.ts', 'src/app/util.ts'],
    ['next to the source', 'src/app/util.spec.ts', 'src/app/util.ts'],
  ])('a matching test is granted as follow-on-test (%s)', (_label, p, src) => {
    const d = GD.grantDecision(F(), p, ctx);
    expect(d).toMatchObject({ decision: 'grant', rule: 'follow-on' });
    expect(d.reason).toBe(`follow-on-test: the test of the owned file ${src}`);
    expect(GD.isAutoGrant(d)).toBe(true);
  });

  it.each([
    ['another stem', 'tests/orchestrator/lib/__tests__/inspectionCells.test.ts'],
    ['an e2e middle part', 'tests/orchestrator/lib/__tests__/inspectionRows.e2e.test.ts'],
    ['another folder', 'tests/other/lib/__tests__/inspectionRows.test.ts'],
    ['a red team test with the same stem', 'tests/orchestrator/lib/__tests__/redteam/inspectionRows.test.ts'],
  ])('a test that does not match is no follow-on grant (%s)', (_label, p) => {
    const d = GD.grantDecision(F(), p, ctx);
    expect(d.rule).not.toBe('follow-on');
    expect(AA.grantReason(F(), p, { config: {}, protectedPaths: STANDARD })).toBeNull();
  });

  it.each([
    ['a hook script\'s test (fix round 1, M1)', 'tests/orchestrator/__tests__/hook-write-guard.test.ts'],
    ['a guard-named test (GUARD_NAME)', 'tests/orchestrator/lib/__tests__/settingsRegistry.test.ts'],
    ['a test under tests/guards/', 'tests/guards/rowCount.test.mjs'],
  ])('a guard test matching an owned file is no follow-on grant and keeps its earlier decision (%s)', (_label, p) => {
    expect(GD.followOnReason(F(), p, STANDARD)).toBeNull();
    const d = GD.grantDecision(F(), p, ctx);
    expect(d).toMatchObject({ decision: 'grant', rule: 'free' });
    expect(GD.isAutoGrant(d)).toBe(false);
    expect(AA.grantReason(F(), p, { config: {}, protectedPaths: STANDARD })).toBeNull();
    expect(plan(F(), [p]).granted).toEqual([]);
  });

  it('the own changelog fragment is granted as own-changelog; another task\'s is asked, never granted', () => {
    const own = GD.grantDecision(F(), 'changelog.d/GD-OPT-1.md', ctx);
    expect(own).toMatchObject({ decision: 'grant', rule: 'follow-on', reason: "own-changelog: the task's own changelog fragment" });
    const other = GD.grantDecision(F(), 'changelog.d/OTHER-2.md', ctx);
    expect(other).toMatchObject({ decision: 'ask', rule: 'other-changelog' });
    expect(AA.grantReason(F(), 'changelog.d/OTHER-2.md', { config: {}, protectedPaths: STANDARD })).toBeNull();
  });

  it('a protected path is never a follow-on grant: the hard list, a protected test folder and a *.baseline.json', () => {
    // A bare protected name on the hard list: asked.
    const hard = GD.grantDecision(F(), 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts', { protectedPaths: [...STANDARD, 'inspectionRows.test.ts'] });
    expect(hard).toMatchObject({ decision: 'ask', rule: 'hard' });
    // A protected red team folder: a reviewer checks it (GRANT-AUTO-3).
    const rt = GD.grantDecision(F(), 'tests/redteam/inspectionRows.test.ts', { protectedPaths: [...STANDARD, 'tests/'] });
    expect(rt).toMatchObject({ decision: 'grant', rule: 'review-grant' });
    // A protected tests/ folder: the follow-on rule leaves it to the rules before (never rule follow-on).
    const prot = GD.grantDecision(F(), 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts', { protectedPaths: [...STANDARD, 'tests/'] });
    expect(prot.rule).not.toBe('follow-on');
    expect(GD.followOnReason(F(), 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts', [...STANDARD, 'tests/'])).toBeNull();
    // A ratchet baseline: no follow-on, and a protected one is asked, never granted as a test-folder file.
    expect(GD.followOnReason(F(), 'tests/guards/inspectionRows.baseline.json', STANDARD)).toBeNull();
    expect(GD.grantDecision(F(), 'tests/guards/inspectionRows.baseline.json', ctx).rule).toBe('free');
    expect(AA.grantReason(F(), 'tests/guards/inspectionRows.baseline.json', { config: {}, protectedPaths: STANDARD })).toBeNull();
    const base = GD.grantDecision(F(), 'plugin/scripts/orchestrator/__tests__/rawQueueSeed.baseline.json', ctx);
    expect(base).toMatchObject({ decision: 'ask', rule: 'baseline' });
    expect(AA.grantReason(F(), 'plugin/scripts/orchestrator/__tests__/rawQueueSeed.baseline.json', { config: {}, protectedPaths: STANDARD })).toBeNull();
  });

  it('merge.autoAgreed off or a proposal: no follow-on grant, the free add as before', () => {
    const p = 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts';
    expect(GD.grantDecision(F(), p, { ...ctx, config: { merge: { autoAgreed: false } } }).rule).toBe('free');
    expect(GD.grantDecision(F({ status: 'proposed' }), p, ctx).rule).toBe('free');
  });

  it('edit --add-files: the matching test and the own fragment are added as granted (logged files-auto-granted), another fragment is the owner\'s', () => {
    const files = ['tests/orchestrator/lib/__tests__/inspectionRows.test.ts', 'changelog.d/GD-OPT-1.md', 'src/other.js', 'changelog.d/OTHER-2.md'];
    const r = plan(F(), files);
    expect(r.add).toEqual(files.slice(0, 3));
    expect(r.granted).toEqual([
      { path: 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts', reason: 'follow-on-test: the test of the owned file plugin/scripts/orchestrator/lib/inspectionRows.js' },
      { path: 'changelog.d/GD-OPT-1.md', reason: "own-changelog: the task's own changelog fragment" },
    ]);
    expect(r.refused).toEqual([expect.objectContaining({ path: 'changelog.d/OTHER-2.md', owner: true })]);
    // The owner adds another task's fragment, and a plain add without autoGrant logs nothing as granted.
    expect(OFA.addFilesPlan(F(), ['changelog.d/OTHER-2.md'], { protectedPaths: STANDARD, owner: true }).add).toEqual(['changelog.d/OTHER-2.md']);
    expect(OFA.addFilesPlan(F(), files.slice(0, 1), { protectedPaths: STANDARD }).granted).toEqual([]);
    // merge.autoAgreed off: added as before, nothing granted.
    expect(plan(F(), files.slice(0, 2), { merge: { autoAgreed: false } }).granted).toEqual([]);
  });

  it('a matching test another active task owns is still refused', () => {
    const p = 'tests/orchestrator/lib/__tests__/inspectionRows.test.ts';
    const r = plan(F(), [p], {}, { tasks: [{ id: 'B-1', status: 'running', owned_files: [p] }] });
    expect(r.add).toEqual([]);
    expect(r.refused[0].reason).toMatch(/active task B-1/);
  });

  // FRICTION-SMALL-1: a tightened ratchet baseline no longer waits on the owner when the task owns its guard; the merge
  // checks the counts (ratchetMerge.test.ts checkBaselinesAtMerge: a lowered count passes, a raised one stops).
  const BL = 'plugin/scripts/orchestrator/__tests__/rawQueueSeed.baseline.json';
  it('edit --add-files of a baseline the task\'s guard owns is granted (rule baseline-guard), logged as an automatic grant', () => {
    const owner = F({ owned_files: ['plugin/scripts/orchestrator/__tests__/rawQueueSeed.test.ts'] });
    const d = GD.grantDecision(owner, BL, ctx);
    expect(d).toMatchObject({ decision: 'grant', rule: 'baseline-guard' });
    expect(d.reason).toMatch(/ratchet baseline of plugin\/scripts\/orchestrator\/__tests__\/rawQueueSeed\.test\.ts; the merge stops a raised count/);
    expect(GD.isAutoGrant(d)).toBe(true);
    const r = plan(owner, [BL]);
    expect(r.add).toEqual([BL]);
    expect(r.granted).toEqual([{ path: BL, reason: d.reason }]);
  });

  it('a baseline whose guard follows an owned source (its test would sit next to it) is granted too', () => {
    const follower = F({ owned_files: ['plugin/scripts/orchestrator/rawQueueSeed.js'] });
    expect(GD.baselineGuard(follower, BL)).toBe('plugin/scripts/orchestrator/rawQueueSeed.js');
    expect(GD.grantDecision(follower, BL, ctx)).toMatchObject({ decision: 'grant', rule: 'baseline-guard' });
  });

  it('a baseline is still asked without its guard, for a proposal, with merge.autoAgreed off, or on the hard list', () => {
    expect(GD.baselineGuard(F(), BL)).toBeNull();
    expect(GD.grantDecision(F(), BL, ctx)).toMatchObject({ decision: 'ask', rule: 'baseline' });
    // Another stem, or the same stem in another folder, is not its guard.
    expect(GD.grantDecision(F({ owned_files: ['plugin/scripts/orchestrator/__tests__/hermeticEnv.test.ts'] }), BL, ctx).rule).toBe('baseline');
    expect(GD.grantDecision(F({ owned_files: ['plugin/scripts/orchestrator/lib/rawQueueSeed.test.ts'] }), BL, ctx).rule).toBe('baseline');
    const owner = F({ owned_files: ['plugin/scripts/orchestrator/__tests__/rawQueueSeed.test.ts'] });
    expect(GD.grantDecision({ ...owner, status: 'proposed' }, BL, ctx).rule).toBe('not-agreed');
    expect(GD.grantDecision(owner, BL, { ...ctx, config: { merge: { autoAgreed: false } } }).rule).toBe('setting-off');
    expect(plan(owner, [BL], { merge: { autoAgreed: false } }).add).toEqual([]);
    // A red team folder that is protected stays on the hard list, guard or not.
    const rt = 'tests/redteam/rawQueueSeed.baseline.json';
    const rtOwner = F({ owned_files: ['tests/redteam/rawQueueSeed.test.ts'] });
    expect(GD.grantDecision(rtOwner, rt, { protectedPaths: [...STANDARD, 'tests/'] })).toMatchObject({ decision: 'ask', rule: 'hard' });
  });
});

describe('OWNED-FILES-AUTO-1: tests that import an owned file, and the files never granted automatically', () => {
  const REGISTRY = JSON.stringify({ guards: [{ id: 'G-1', command: 'npx vitest run src/__tests__/limits.test.ts', fixture: null }, { id: 'G-2', command: null, fixture: 'src/__tests__/fixed.test.ts', status: 'retired' }] });
  const IMPORTS = "import { rows } from '../rows';\n";
  /** A project that is not this repo: the files by path. */
  const files = (extra: Record<string, string> = {}) => (p: string) =>
    ({ '.ravenseat/guards.json': REGISTRY, 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }', ...extra })[p] ?? null;
  const t = (extra: Task = {}) => T({ id: 'ANY-1', mission: 'Add a row.', owned_files: ['src/rows.ts'], ...extra });
  const decide = (p: string, readText: (p: string) => string | null, extra: Record<string, unknown> = {}, task = t()) =>
    GD.grantDecision(task, p, { protectedPaths: STANDARD, config: {}, readText, ...extra });

  it.each([
    ['a relative import', 'src/__tests__/table.test.ts', IMPORTS],
    ['a .test.mjs file with require()', 'src/__tests__/table.test.mjs', "const r = require('../rows.ts');"],
    ['an alias of the root tsconfig.json', 'e2e/table.test.ts', "import { rows } from '@/rows';"],
  ])('a test that imports an owned file is an automatic grant (%s)', (_label, p, text) => {
    const d = decide(p, files({ [p]: text }));
    expect(d).toEqual({ decision: 'grant', rule: 'follow-on', reason: 'follow-on-test: a test that imports the owned file src/rows.ts' });
    expect(GD.isAutoGrant(d)).toBe(true);
    expect(d.reason).toMatch(GD.FOLLOW_ON_REASON);
  });

  it('a test that imports no owned file, or cannot be read, is no automatic grant', () => {
    const p = 'src/__tests__/table.test.ts';
    expect(GD.isAutoGrant(decide(p, files({ [p]: "import { cells } from '../cells';" })))).toBe(false);
    expect(GD.isAutoGrant(decide(p, files()))).toBe(false);
    expect(
      GD.isAutoGrant(
        decide(p, (f) => {
          if (f === p) throw new Error('EBUSY');
          return files()(f);
        }),
      ),
    ).toBe(false);
  });

  it('a non-test file that imports an owned file is never granted by the rule', () => {
    const d = decide('src/table.ts', files({ 'src/table.ts': "import { rows } from './rows';" }));
    expect(GD.isAutoGrant(d)).toBe(false);
  });

  it('ASK-TEXT-1: the first-round and the fix-round text both say that a track never asks whether to split', () => {
    const MT = require('../../../../plugin/scripts/orchestrator/missionText.js');
    const template = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/docs/mission-template.md'), 'utf8');
    const common = MT.makeQueueCommon(template, '/s', {});
    for (const fix of [false, true]) {
      const text: string = MT.filterClass(common, 'K', { fix });
      expect(text.match(/Never ask whether to split: propose the task with `[^`]* add`(?: \(`help add`\))?, deliver the rest; the owner approves the proposal as usual\./g), `fix ${fix}`).toHaveLength(1);
    }
  });

  it('ASK-TEXT-1: another task\'s file is still refused for every active owner, and the reason names the two ways on', () => {
    const p = 'src/table.ts';
    for (const status of ['running', 'picked', 'review']) {
      const d = GD.grantDecision(t(), p, { tasks: [{ id: 'B-1', status, owned_files: [p] }], protectedPaths: STANDARD });
      expect(d, status).toMatchObject({ decision: 'refuse', rule: 'other-task' });
      expect(d.reason).toBe('owned by the active task B-1: write a WIRE line in the report, or wait until B-1 is merged');
    }
  });

  it('a test another active task owns is refused, import or not', () => {
    const p = 'src/__tests__/table.test.ts';
    expect(decide(p, files({ [p]: IMPORTS }), { tasks: [{ id: 'B-1', status: 'running', owned_files: [p] }] })).toMatchObject({ decision: 'refuse', rule: 'other-task' });
  });

  it('a file only tests use is an automatic grant (tests-only)', () => {
    const there = files({ 'src/__tests__/helpers/seed.ts': 'export const seed = 1;', 'tests/fixtures/rows.json': '[]' });
    expect(decide('src/__tests__/helpers/seed.ts', there)).toMatchObject({ decision: 'grant', rule: 'follow-on', reason: expect.stringMatching(/^tests-only:/) });
    expect(decide('tests/fixtures/rows.json', there)).toMatchObject({ rule: 'follow-on' });
    // OWNED-FILES-AUTO-2: one that is not there is a plain add, never an automatic grant and never refused.
    expect(decide('src/__tests__/helpers/seed.ts', files())).toMatchObject({ decision: 'grant', rule: 'free' });
  });

  it.each([
    ['a helper that imports auth code', 'tests/helpers/login.ts', "import { sign } from '../../src/auth/session';", {}],
    ['a mock in a test folder', 'src/__mocks__/user.ts', "export * from '../auth/user';", {}],
    ['vi.mock alone', 'src/__tests__/table.test.ts', `${IMPORTS}vi.mock('../auth/session');`, {}],
    ['jest.requireActual alone', 'src/__tests__/table.test.ts', `${IMPORTS}jest.requireActual('../auth/session');`, {}],
    ['new URL', 'src/__tests__/table.test.ts', `${IMPORTS}await import(new URL('../auth/session.ts', import.meta.url).href);`, {}],
    ['a renamed require', 'src/__tests__/table.test.ts', `${IMPORTS}const load = require; load('../rls');`, {}],
    ['an escaped letter', 'src/__tests__/table.test.ts', `${IMPORTS}vi.mock('../\\u0061uth/session');`, {}],
    ['a text that ends like a doc name', 'src/__tests__/table.test.ts', `${IMPORTS}vi.mock('../auth/session'); // see notes.md`, {}],
    ['a tsconfig alias to an auth folder', 'src/__tests__/table.test.ts', `${IMPORTS}const a = 'a b'+'x'; vi.mock('@s/session');`, { 'tsconfig.json': '{ "compilerOptions": { "paths": { "@s/*": ["./src/auth/*"] } } }' }],
  ])('a test or helper that reaches auth or RLS code is no automatic grant (%s)', (_label, p, text, extra) => {
    const read = files({ [p]: text, ...(extra as Record<string, string>) });
    expect(GD.neverAutoFor(t(), p, { readText: read })).toBe('a test that names auth or RLS code');
    expect(decide(p, read)).toMatchObject({ decision: 'grant', rule: 'free' });
  });

  it('a test body with only the words author or urls is still an automatic grant', () => {
    const p = 'src/__tests__/table.test.ts';
    const read = files({ [p]: `${IMPORTS}// The author of each row, and the authors' urls.\nexpect(rows[0].author).toBe(urls[0]);\n` });
    expect(GD.neverAutoFor(t(), p, { readText: read })).toBeNull();
    expect(GD.isAutoGrant(decide(p, read))).toBe(true);
  });

  it('receive passes the reader on: grantReason and grantFor decide from the text they are given', () => {
    const p = 'src/__tests__/table.test.ts';
    const o = (text: string) => ({ config: {}, protectedPaths: STANDARD, readText: files({ [p]: text }) });
    expect(AA.grantReason(t(), p, o(IMPORTS))).toMatch(/^follow-on-test:/);
    expect(AA.grantFor(t(), o(IMPORTS))(p)).toMatch(/^follow-on-test:/);
    expect(AA.grantFor(t(), o(`${IMPORTS}import '../auth/session';`))(p)).toBeNull();
  });

  const NEVER: [string, string, RegExp][] = [
    ['a migration', 'db/migrations/rows.test.ts', /migration/],
    ['an auth file', 'src/auth/__tests__/login.test.ts', /auth or RLS/],
    ['an auth file by its camelCase name', 'src/__tests__/useAuth.test.ts', /auth or RLS/],
    ['an RLS file', 'tests/rls/orders.test.ts', /auth or RLS/],
    ['an RLS file spelled out', 'tests/row-level-security.test.ts', /auth or RLS/],
    ['a guard test in tests/guards', 'tests/guards/rowCount.test.mjs', /guard test/],
    ['a guard test the registry runs', 'src/__tests__/limits.test.ts', /guard registry/],
    ['a guard test the registry names as a fixture', 'src/__tests__/fixed.test.ts', /guard registry/],
  ];
  it.each(NEVER)('%s that imports an owned file is not granted for that import', (_label, p, why) => {
    const read = files({ [p]: "import { rows } from '../rows';\nimport { more } from '@/rows';\n" });
    expect(GD.importedOwned(t(), p, { readText: read })).toBe('src/rows.ts');
    expect(GD.neverAutoReason(p, { readText: read })).toMatch(why);
    expect(GD.isAutoGrant(decide(p, read))).toBe(false);
    // In a protected folder the owner is asked; a guard test is a review-grant. Named in the mission, an auth or RLS file
    // is a review-grant too, and a migration still asks.
    const named = t({ mission: `Change ${p}.` });
    const wide = { protectedPaths: [...STANDARD, 'src/', 'tests/', 'db/'] };
    const guard = /guard/.test(why.source);
    const migration = /migrations/.test(p);
    expect(decide(p, read, wide)).toMatchObject(guard ? { decision: 'grant', rule: 'review-grant' } : { decision: 'ask', rule: migration ? 'hard' : 'never-auto' });
    expect(decide(p, read, wide, named)).toMatchObject(migration ? { decision: 'ask', rule: 'hard' } : { decision: 'grant', rule: 'review-grant' });
    expect(decide(p, read, wide, t({ mission: `Fix the rows. Do not touch ${p}.` })).decision).toBe('ask');
    expect(decide(p, read, wide, { ...named, approved_by: 'owner', approved: '2026-12-22T00:00:00.000Z' })).toMatchObject({ decision: 'grant', rule: 'owner-approved' });
  });

  it('a guard registry that cannot be read stops the automatic grant; "author" is no auth word', () => {
    const p = 'src/__tests__/author.test.ts';
    expect(GD.isAutoGrant(decide(p, files({ [p]: IMPORTS })))).toBe(true);
    expect(GD.isAutoGrant(decide(p, files({ [p]: IMPORTS, '.ravenseat/guards.json': '{ broken' })))).toBe(false);
  });

  it('the registry is read where inspection.registryFile puts it', () => {
    const p = 'src/__tests__/moved.test.ts';
    const read = files({ [p]: IMPORTS, 'ci/guards.json': JSON.stringify({ guards: [{ command: `npx jest ${p}` }] }) });
    expect(GD.isAutoGrant(decide(p, read))).toBe(true);
    expect(GD.isAutoGrant(decide(p, read, { config: { inspection: { registryFile: 'ci/guards.json' } } }))).toBe(false);
  });

  const P = 'src/__tests__/table.test.ts';
  const withGuard = (guard: Record<string, unknown>, extra: Record<string, string> = {}) =>
    files({ [P]: IMPORTS, '.ravenseat/guards.json': JSON.stringify({ guards: [{ id: 'G-9', ...guard }] }), ...extra });
  const scripts = (s: Record<string, string>) => ({ 'package.json': JSON.stringify({ scripts: s }) });

  it.each([
    ['an npm script that runs tests', 'npm run test:guards', scripts({ 'test:guards': 'vitest run src' })],
    ['an npm script that is not there', 'npm run test:guards', {}],
    ['a package.json that cannot be read', 'npm run lint', { 'package.json': '{ broken' }],
    ['a static check with a test run after it', 'npm run lint', scripts({ lint: 'eslint . && vitest run' })],
    ['a static check with a post script', 'npm run lint', scripts({ lint: 'eslint .', postlint: 'vitest run' })],
    ['npm test', 'npm test', {}],
    ['a folder', 'npx vitest run src/__tests__/', {}],
    ['a glob', 'npx vitest run src/**/*.test.ts', {}],
    ['a name filter', 'npx vitest run table', {}],
    ['no file at all', 'npx vitest run', {}],
    ['a filter next to an exact file', 'npx vitest run src/__tests__/limits.test.ts table', {}],
    ['an option', 'npx jest --testPathPattern table src/__tests__/limits.test.ts', {}],
    ['file::case', 'npx vitest run src/__tests__/limits.test.ts::rows', {}],
    ['a cd first', 'cd src && npx vitest run __tests__/limits.test.ts', {}],
    ['a second command after an exact file', 'node --test src/__tests__/limits.test.mjs; npm test', {}],
    ['a path with ..', 'npx vitest run src/x/../__tests__/table.test.ts', {}],
    ['a regular expression', 'npx jest src/.*.test.ts', {}],
    ['another program', 'make guards', {}],
    ['a command that is no text', ['npx', 'vitest'], {}],
  ])('a guard command that does not spell out its test files stops every automatic test grant (%s)', (_label, command, extra) => {
    const read = withGuard({ command }, extra as Record<string, string>);
    expect(GD.neverAutoReason(P, { readText: read })).toMatch(/maybe a guard test/);
    for (const p of [P, 'src/__tests__/helpers/seed.ts']) {
      // As before the rule: a free file is a plain add, never refused.
      expect(decide(p, read)).toMatchObject({ decision: 'grant', rule: 'free' });
      expect(decide(p, read, { protectedPaths: [...STANDARD, 'src/'] })).toMatchObject({ decision: 'grant', rule: 'review-grant' });
    }
  });

  it.each([
    ['another exact test file', 'npx vitest run src/__tests__/limits.test.ts', {}],
    ['two exact files with node --test', 'node --test ./tests/a.test.mjs tests/b.test.mjs', {}],
    ['a static check', 'npx eslint src --max-warnings=0', {}],
    ['an npm script that is one static check', 'npm run lint', scripts({ lint: 'eslint . --cache --cache-location node_modules/.cache/eslint/' })],
    ['no command', null, {}],
  ])('a guard command shown not to run the test leaves the grant (%s)', (_label, command, extra) => {
    expect(decide(P, withGuard({ command }, extra as Record<string, string>))).toMatchObject({ rule: 'follow-on' });
  });

  it('a registered path counts as a part of the full path, for a snapshot and a fixture folder too; a fixture glob stops all', () => {
    const none = (p: string, guard: Record<string, unknown>) => expect(GD.isAutoGrant(decide(p, withGuard(guard)))).toBe(false);
    none(P, { command: 'npx vitest run Table.test.ts' });
    none('src/__tests__/__snapshots__/table.test.ts.snap', { command: `npx vitest run ${P}` });
    none(P, { fixture: './src/__tests__' });
    none(P, { fixture: 'e2e/*.test.ts' });
    none(P, { fixture: 'e2e/{a,b}.test.ts' });
    none(P, { fixture: 'e2e/[ab].test.ts' });
    // The runner is read like the command (OWNED-FILES-AUTO-2).
    none(P, { command: 'npm run lint', runner: `npx vitest run ${P}` });
    none(P, { runner: 'npm run test:guards' });
    expect(decide(P, withGuard({ runner: 'npx vitest run e2e/a.test.ts', fixture: 'e2e/' }))).toMatchObject({ rule: 'follow-on' });
    expect(decide(P, withGuard({ fixture: 'e2e/a.test.ts' }))).toMatchObject({ rule: 'follow-on' });
  });

  it.each(['authenticated', 'unauthorized', 'authorizer', 'authorisation', 'useauth', 'authguard', 'oauthclient', 'OAuth2Client', 'authority', 'rlspolicies', 'testRLS', 'rowlevelsecurity', 'row_level_security'])(
    'an inflection or compound is an auth or RLS file (%s)',
    (name) => {
      const p = `src/__tests__/${name}.test.ts`;
      expect(GD.neverAutoReason(p, { readText: files() })).toMatch(/auth or RLS/);
      expect(GD.isAutoGrant(decide(p, files({ [p]: IMPORTS })))).toBe(false);
    },
  );
  it.each(['author', 'coauthors', 'authored', 'urls', 'imageUrls', 'parseurls'])('%s is no auth or RLS word', (name) => {
    const p = `src/__tests__/${name}.test.ts`;
    expect(decide(p, files({ [p]: IMPORTS }))).toMatchObject({ rule: 'follow-on' });
  });

  it('documentation is exempt by its extension, not by a docs/ folder', () => {
    expect(GD.neverAutoReason('docs/auth/flow.md', { readText: files() })).toBeNull();
    expect(GD.neverAutoReason('docs/auth/login.test.ts', { readText: files() })).toMatch(/auth or RLS/);
    expect(GD.isAutoGrant(decide('docs/auth/__tests__/seed.ts', files()))).toBe(false);
  });

  it.each([
    ['the imported source', 'tests/session.test.ts', "import '../src/auth/session';", ['src/auth/session.ts']],
    ['an imported source in an owned folder', 'tests/session.test.ts', "import '../src/auth/session';", ['src/']],
    ['a second import', 'tests/session.test.ts', "import '../src/rows';\nimport '../src/auth/session';", ['src/rows.ts', 'src/auth/session.ts']],
    ['an import the task does not own', 'tests/session.test.ts', "import '../src/rows';\nimport '../src/auth/session';", ['src/rows.ts']],
    ['the source matched by name', 'tests/auth/__tests__/session.test.ts', '', ['plugin/scripts/auth/session.js']],
    ['an imported migration', 'tests/session.test.ts', "import '../db/changes/001';", ['db/changes/001.ts']],
  ])('a test of an auth, RLS or migration source is not granted (%s)', (_label, p, text, owned_files) => {
    const task = t({ owned_files });
    const config = { migrations: { folder: 'db/changes' } };
    const read = files({ [p]: text });
    expect(GD.neverAutoFor(task, p, { config, readText: read })).toMatch(/auth or RLS|migration/);
    expect(decide(p, read, { config }, task)).toMatchObject({ decision: 'grant', rule: 'free' });
    // Protected: a test with an auth name is asked, one with a neutral name is a review-grant (GRANT-AUTO-3).
    const wide = decide(p, read, { config, protectedPaths: [...STANDARD, 'tests/'] }, task);
    expect(wide).toMatchObject(p.includes('auth') ? { decision: 'ask', rule: 'never-auto' } : { decision: 'grant', rule: 'review-grant' });
  });

  it('a test in the project\'s own migrations.folder is a migration', () => {
    const p = 'db/changes/rows.test.ts';
    const read = files({ [p]: "import '../../src/rows';" });
    expect(decide(p, read)).toMatchObject({ rule: 'follow-on' });
    expect(decide(p, read, { config: { migrations: { folder: 'db/changes/' } } })).toMatchObject({ rule: 'free' });
  });

  it('an owned folder counts as the imported file', () => {
    expect(decide(P, files({ [P]: IMPORTS }), {}, t({ owned_files: ['src/'] })).rule).toBe('owned');
    const p = 'e2e/table.test.ts';
    expect(decide(p, files({ [p]: "import '../src/rows';" }), {}, t({ owned_files: ['src/'] }))).toMatchObject({ rule: 'follow-on', reason: expect.stringMatching(/owned file src\/$/) });
  });

  describe('the default reader (no readText, as edit --add-files and receive call it)', () => {
    const ROOTS = require('../../../../plugin/scripts/orchestrator/lib/projectRoot.js');
    const write = (dir: string, p: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(emptyProject, dir, p)), { recursive: true });
      fs.writeFileSync(path.join(emptyProject, dir, p), text);
    };
    const reason = () => AA.grantReason(t({ branch: 'queue/ANY-1' }), P, { config: {}, protectedPaths: STANDARD });

    it('reads the branch when the task\'s branch is not checked out here, and never falls back to the main tree', () => {
      const roots = { main: path.join(emptyProject, 'b-main'), tree: path.join(emptyProject, 'b-main') };
      write('b-main', P, IMPORTS);
      write('b-main', '.git/HEAD', 'ref: refs/heads/main\n');
      const asked: string[] = [];
      const branchFile = (text: string | null) => (_root: string, branch: string, p: string) => {
        asked.push(`${branch}:${p}`);
        return p === P ? text : null;
      };
      const auto = (text: string | null) => {
        const task = t({ branch: 'queue/ANY-1' });
        // No git here, so no link either: without realPath the failed link read alone would give a review-grant.
        return GD.isAutoGrant(GD.grantDecision(task, P, { protectedPaths: STANDARD, config: {}, realPath: (p: string) => p, readText: GD.repoReader(task, { git: branchFile(text), roots }) }));
      };
      expect(auto(IMPORTS)).toBe(true);
      expect(asked).toEqual([`queue/ANY-1:${P}`, 'queue/ANY-1:tsconfig.json']); // each file once, the registry never
      expect(auto(`${IMPORTS}import '../auth/session';`)).toBe(false);
      expect(auto(null)).toBe(false);
      // No branch yet (at add): the main tree.
      expect(GD.repoReader(t(), { roots })(P)).toBe(IMPORTS);
      const broken = GD.repoReader(t({ branch: 'queue/ANY-1' }), { roots, git: () => { throw new Error('git failed'); } });
      expect(GD.neverAutoFor(t(), P, { readText: broken })).toBe('a test that cannot be read');
    });

    const guard = JSON.stringify({ guards: [{ id: 'G-1', fixture: P }] });

    it('reads the test in the track\'s tree and the guard registry in the main tree only', () => {
      const rootsBefore = ROOTS.roots;
      ROOTS.roots = () => ({ tree: path.join(emptyProject, 'tree'), main: path.join(emptyProject, 'main') });
      delete process.env.QUEUE_GIT;
      try {
        // A linked work tree on the task's branch: its .git is a file that names the folder with HEAD.
        write('tree', '.git', `gitdir: ${path.join(emptyProject, 'gitdir')}\n`);
        write('gitdir', 'HEAD', 'ref: refs/heads/queue/ANY-1\n');
        expect(reason()).toBeNull();
        write('main', P, IMPORTS);
        expect(reason()).toBeNull();
        write('tree', P, IMPORTS);
        expect(reason()).toMatch(/^follow-on-test: a test that imports the owned file src\/rows\.ts/);
        // Only the main tree's registry counts: a track cannot take a test off it (or put one on it) in its worktree.
        write('tree', '.ravenseat/guards.json', guard);
        expect(reason()).not.toBeNull();
        write('main', '.ravenseat/guards.json', guard);
        write('tree', '.ravenseat/guards.json', '{"guards":[]}');
        expect(reason()).toBeNull();
      } finally {
        process.env.QUEUE_GIT = emptyProject;
        ROOTS.roots = rootsBefore;
      }
    });
  });

  describe('ALIAS-READ-1: the path aliases of main and of the track\'s own copy both count', () => {
    const TEXT = `${IMPORTS}vi.mock('@s/session');`;
    const ALIAS = '{ "compilerOptions": { "paths": { "@s/*": ["./src/auth/*"] } } }';
    const NONE = '{ "compilerOptions": {} }';
    const wide = { protectedPaths: [...STANDARD, 'src/'] };
    /** The track's tsconfig.json and main's: null is no file, 'broken' is a read that fails. */
    const two = (own: string | null, main: string | null) => (p: string, { mainOnly = false } = {}) => {
      if (p !== 'tsconfig.json') return files({ [P]: TEXT })(p);
      const text = mainOnly ? main : own;
      if (text === 'broken') throw new Error('EBUSY');
      return text;
    };
    const plain = { decision: 'grant', rule: 'plausible' };

    it.each([
      ['on main, taken out in the track', NONE, ALIAS, /auth or RLS code by a path alias on main/],
      ['on main, tsconfig.json deleted in the track', null, ALIAS, /auth or RLS code by a path alias on main/],
      ['added by the track', ALIAS, NONE, /auth or RLS code/],
      ['added by the track, main cannot be read', ALIAS, 'broken', /auth or RLS code/],
    ])('an alias to auth code %s: granted, and reviewer-security is told', (_label, own, main, why) => {
      const d = decide(P, two(own, main), wide);
      expect(d).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringMatching(why) });
      const told = GD.reviewGrants(t(), [P], { protectedPaths: wide.protectedPaths, autoGrant: () => d.reason });
      expect(GD.reviewGrantBrief(told)).toContain(P);
    });

    it.each([
      ['no tsconfig.json in either', null, null],
      ['main cannot be read', NONE, 'broken'],
      ['a tsconfig.json on main that does not parse', NONE, '{ broken'],
    ])('%s: as before', (_label, own, main) => {
      expect(decide(P, two(own, main), wide)).toMatchObject(plain);
      expect(decide(P, two(own, main))).toMatchObject({ rule: 'follow-on' });
    });

    it('main\'s alias alone never turns a grant into a question, also where a review-grant is not given', () => {
      // A mission that cannot be read gives no review-grant (missionUnread); the plausible grant stays a grant.
      const task = t({ mission: 'docs/missions/gone.md' });
      const o = { ...wide, readMission: () => null };
      expect(decide(P, two(NONE, NONE), o, task)).toMatchObject(plain);
      expect(decide(P, two(NONE, ALIAS), o, task)).toMatchObject({ decision: 'grant', rule: 'review-grant' });
      expect(decide(P, two(ALIAS, NONE), o, task)).toMatchObject({ decision: 'ask' });
    });
  });

  describe('ALIAS-READ-1: the review-grants of a packed task', () => {
    const remark = (p: string) => `2026-12-22T00:00:00.000Z ${require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js').grantedRemark([{ path: p, reason: 'review-grant: a hook' }])}`;
    const part = (id: string, p: string, extra: Task = {}) => ({ id, status: 'cancelled', remarks: [remark(p)], ...extra });
    const paths = (list: { path: string }[]) => list.map((g) => g.path);

    it('reads the parts in the queue, the archived ones and the parts of a part, each once', () => {
      const pack = { id: 'P', merged_from: ['A-RV1', 'B-RV1', 'gone'] };
      const tasks = [pack, part('A-RV1', 'hooks/a.mjs', { merged_from: ['C-RV1', 'P'] })];
      const archive = () => [part('B-RV1', 'hooks/b.mjs'), part('C-RV1', 'hooks/c.mjs')];
      expect(paths(GD.reviewGrants(pack, [], { tasks, archive })).sort()).toEqual(['hooks/a.mjs', 'hooks/b.mjs', 'hooks/c.mjs']);
    });

    it('an archive that cannot be read throws (receive then asks for the whole diff), and is read only for a part that is not in the queue', () => {
      const archive = () => {
        throw new Error('broken');
      };
      expect(() => GD.reviewGrants({ id: 'P', merged_from: ['A-RV1'] }, [], { archive })).toThrow('broken');
      expect(paths(GD.reviewGrants({ id: 'P', merged_from: ['A-RV1'] }, [], { tasks: [part('A-RV1', 'hooks/a.mjs')], archive }))).toEqual(['hooks/a.mjs']);
      expect(GD.reviewGrants({ id: 'P' }, [], { archive })).toEqual([]);
    });
  });

  it('the own changelog fragment stays a grant for a task with an auth word in its id', () => {
    expect(decide('changelog.d/AUTH-1.md', files(), {}, t({ id: 'AUTH-1' }))).toMatchObject({ decision: 'grant', rule: 'follow-on' });
  });
});

describe('GRANT-AUTO-3: agreed work gets every source file, a reviewer checks it; real harm still asks', () => {
  const O = 'plugin/scripts/orchestrator';
  const ctx = { protectedPaths: STANDARD, config: {}, readText: PLAIN };
  // A mission that names none of the files.
  const A = (extra: Task = {}) => T({ id: 'GA-1', mission: 'Fix the reported findings.', owned_files: ['src/a.js'], ...extra });

  // The 23 files the owner had to grant on 22.12 (merge-track.mjs twice).
  const REPLAY = [
    `${O}/cli/run.mjs`, `${O}/cli/doctor.mjs`, `${O}/lib/approval/shellWrites.js`, `${O}/lib/clientPresence.js`, 'plugin/skills/pick/SKILL.md',
    'tests/orchestrator/lib/__tests__/queueClient.test.ts', 'tests/orchestrator/lib/__tests__/shellWrites.test.ts', 'tests/orchestrator/lib/__tests__/clientPresence.test.ts',
    `${O}/merge-track.mjs`, `${O}/merge-track.mjs`, 'eslint-rules/no-raw-git-init-in-tests.test.mjs', 'eslint-rules/client-for-host.mjs',
    `${O}/lib/writeGuard.js`, `${O}/lib/queueConfig.js`, `${O}/lib/settingsAdvise.js`, `${O}/lib/secretReads.js`, `${O}/hook-read-guard.mjs`,
    `${O}/hook-push-guard.mjs`, 'tests/orchestrator/lib/__tests__/settingsRegistry.test.ts', `${O}/gates.mjs`, `${O}/hook-context.mjs`,
    `${O}/cli/merge/afterMerge.mjs`, `${O}/lib/settingsRegistry.js`,
  ];
  /** The guard registry as this repo has it: cli/run.mjs is a registered guard script. */
  const REGISTERED = (p: string) => (p === '.ravenseat/guards.json' ? JSON.stringify({ guards: [{ id: 'G-1', command: `node ${O}/cli/run.mjs --check` }] }) : PLAIN(p));

  it('acceptance 1: none of the 23 replay files asks (GRANT-ASK-LESS-1: shellWrites.js and the push guard hook too)', () => {
    expect(REPLAY).toHaveLength(23);
    expect(REPLAY.filter((p) => GD.grantDecision(A(), p, { ...ctx, readText: REGISTERED }).decision !== 'grant')).toEqual([]);
  });

  // The paths the released rules (origin/main grantDecision.test.ts) grant to agreed work, plus the guard script.
  it.each([
    ['src/app.js', {}],
    [`${O}/lib/newThing.js`, { existsAtBase: () => false }],
    [`${O}/cli/inspection.mjs`, {}],
    [`${O}/__tests__/inspection.test.ts`, {}],
    [`${O}/__tests__/inspection.test.ts`, { readText: () => null }],
    ['docs/queue/inspection.md', { protectedPaths: WIDE }],
    [`${O}/lib/helpText.js`, {}],
    ['plugin/CHANGELOG.md', { protectedPaths: WIDE }],
    [`${O}/lib/inspectionCells.js`, {}],
    [`${O}/cli/doctorRepo.mjs`, {}],
    ['scripts/orchestrator/lib/rows.js', {}],
    ['tests/orchestrator/__tests__/redteam/x.test.ts', {}],
    ['tests/guards/rowCount.test.mjs', { protectedPaths: [...STANDARD, 'tests/'] }],
    [`${O}/cli/run.mjs`, { readText: REGISTERED }],
    // KS-S71: a TypeScript guard run by its built .js name is a guard script too, so a review-grant.
    ['plugin/scripts/check-rows.ts', { readText: (p: string) => (p === '.ravenseat/guards.json' ? JSON.stringify({ guards: [{ id: 'G-2', command: 'node dist/check-rows.js' }] }) : PLAIN(p)) }],
  ] as [string, Record<string, unknown>][])('acceptance 2: %s, granted by the released rules, never asks', (p, more) => {
    expect(GD.grantDecision(T(), p, { ...ctx, ...more }).decision).toBe('grant');
  });

  it.each([
    ['a secret', 'config/secrets.json'],
    ['an env file', '.env'],
    ['settings.json', '.claude/settings.json'],
    ['the queue config', 'queue.config.json'],
    ['a CI file', '.github/workflows/ci.yml'],
    ['the shipped CI template', 'plugin/templates/ci-github.yml'],
    ['a migration', 'supabase/migrations/001_x.sql'],
    ['an auth file', `${O}/lib/authSession.js`],
    ['an RLS file', `${O}/lib/rlsPolicies.js`],
    ['an auth file with data', `${O}/lib/authRows.json`],
    ['hooks.json', 'plugin/hooks/hooks.json'],
    ['settings.json in the code folder', `${O}/lib/settings.json`],
    ['a secret in the code folder', `${O}/lib/secrets.json`],
    ['.mcp.json', '.mcp.json'],
    ['.mcp.json in the code folder', `${O}/.mcp.json`],
    ['the package file', 'package.json'],
    ['a package file in the code folder', `${O}/package.json`],
    ['a lockfile', 'package-lock.json'],
    ['a baseline in the code folder', `${O}/lib/settings/rows.baseline.json`],
    ['a data file outside the code folder', 'plugin/skills/pick/rows.json'],
    ['pyproject.toml', 'pyproject.toml'],
    ['Cargo.toml', 'Cargo.toml'],
    ['setup.cfg', 'setup.cfg'],
    ['tox.ini', 'tox.ini'],
    ['a Makefile', 'Makefile'],
    ['the git hook config', '.pre-commit-config.yaml'],
    ['an agent in .claude/', '.claude/agents/x.md'],
    ['a script in .husky/', '.husky/pre.sh'],
    ['a test config in .claude/', '.claude/jest.config.js'],
    ['a lint config in the CI folder', '.github/eslint.config.mjs'],
    ['a type config in the migration folder', 'supabase/migrations/tsconfig.json'],
  ])('acceptance 3: %s asks when the mission does not name it', (_label, p) => {
    const wide = { ...ctx, protectedPaths: [...STANDARD, 'plugin/'] };
    expect(GD.grantDecision(A(), p, wide).decision).toBe('ask');
    // Next to an owned file, and named by a task the owner did not approve: still asked, but an auth or RLS file it names
    // is a review-grant.
    const near = { owned_files: [`${p.slice(0, p.lastIndexOf('/') + 1)}near.js`] };
    expect(GD.grantDecision(A(near), p, wide).decision).toBe('ask');
    const reviewed = /^an (auth|RLS) file/.test(_label);
    expect(GD.grantDecision(A({ mission: `Change ${p}.`, ...near }), p, wide)).toMatchObject(reviewed ? { decision: 'grant', rule: 'review-grant' } : { decision: 'ask' });
    if (p.includes('/')) {
      const owner = A({ mission: `Change ${p}.`, approved_by: 'owner', approved: '2026-12-22T00:00:00.000Z' });
      expect(GD.grantDecision(owner, p, wide)).toMatchObject({ decision: 'grant', rule: 'owner-approved' });
    }
  });

  // GRANT-ASK-LESS-1 (owner 26.12): the guard code, data files and check configs the owner always said yes to.
  it.each([
    `${O}/lib/pushGuard.js`, `${O}/lib/pushGuardFallback.js`, `${O}/hook-push-guard.mjs`, `${O}/lib/approval/ownerLine.js`, `${O}/lib/approval/spend.js`, `${O}/lib/approvalAsk.js`,
    `${O}/lib/grantDecision.js`, `${O}/lib/autoAgreed.js`, `${O}/lib/ownedFilesAdd.js`, `${O}/lib/settings/keywords.json`,
    `${O}/review-packs/packs.json`, `${O}/failure-rules.json`,
    'vitest.config.mjs', 'vitest.workspace.json', 'jest.config.js', 'playwright.config.ts', 'cypress.config.ts', 'karma.conf.js', '.mocharc.yml', 'eslint.config.mjs', '.eslintrc.json',
    'biome.json', 'tsconfig.json', 'apps/web/tsconfig.build.json', 'pytest.ini', 'mypy.ini', 'conftest.py', '.coveragerc', '.flake8', '.golangci.yml', 'phpunit.xml', '.rspec',
  ])('GRANT-ASK-LESS-1: %s is a review-grant for agreed work, with no owner question', (p) => {
    expect(GD.grantDecision(A(), p, ctx)).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringMatching(/^review-grant: /) });
  });

  // One path of each kind (guard code, a data file, a check config): the asks do not depend on the name within a kind.
  describe.each([`${O}/lib/pushGuard.js`, `${O}/review-packs/packs.json`, 'vitest.config.mjs'])('GRANT-ASK-LESS-1: %s', (p) => {
    it.each([
      ['a proposal', { status: 'proposed' }, {}],
      ['a mission that forbids the file', { mission: `Fix the board. Do not touch ${p}.` }, {}],
      ['a mission file that cannot be read', { mission: 'plans/gone.md' }, { readMission: () => null }],
      ['a guard registry that cannot be read', {}, { readText: (f: string) => (f === '.ravenseat/guards.json' ? '{ broken' : PLAIN(f)) }],
      ['merge.autoAgreed off', {}, { config: { merge: { autoAgreed: false } } }],
    ] as [string, Task, Record<string, unknown>][])('is asked for %s', (_label, extra, more) => {
      expect(GD.grantDecision(A(extra), p, { ...ctx, ...more }).decision).toBe('ask');
    });
  });

  it('GRANT-ASK-LESS-1: a data file that is named, or next to an owned file, is a review-grant too, never a plain one', () => {
    const p = `${O}/review-packs/packs.json`;
    const near = { owned_files: [`${O}/review-packs/near.js`] };
    for (const t of [A({ mission: `Change ${p}.` }), A(near)]) expect(GD.grantDecision(t, p, ctx)).toMatchObject({ decision: 'grant', rule: 'review-grant' });
    expect(GD.grantDecision(A({ ...near, mission: 'Fix the board. Do not touch packs.json.' }), p, ctx)).toMatchObject({ decision: 'ask', reason: expect.stringMatching(/^a data file/) });
  });

  const GUARD = `${O}/hook-write-guard.mjs`;
  it('the reason starts with review-grant, reads back from the remark and is logged as an automatic grant', () => {
    const d = GD.grantDecision(A(), GUARD, ctx);
    expect(d).toMatchObject({ decision: 'grant', rule: 'review-grant' });
    expect(GD.isAutoGrant(d)).toBe(true);
    const remark = OFA.grantedRemark([{ path: GUARD, reason: d.reason }]);
    expect(GD.reviewGrants(A({ remarks: [remark, remark] }), [])).toEqual([{ path: GUARD, reason: d.reason }]);
  });

  it.each([
    ['a proposal', A({ status: 'proposed' }), {}],
    ['merge.autoAgreed off', A(), { config: { merge: { autoAgreed: false } } }],
    ['a mission that forbids the file', A({ mission: `Fix the board. Do not touch ${GUARD}.` }), {}],
    ['no mission', A({ mission: '' }), {}],
    ['a mission file that cannot be read', A({ mission: 'plans/gone.md' }), { readMission: () => null }],
    ['a mission file that forbids the file', A({ mission: 'plans/m.md' }), { readMission: () => `Fix it.\nDo not touch ${GUARD}.` }],
    ['a guard registry that cannot be read', A(), { readText: (p: string) => (p === '.ravenseat/guards.json' ? '{ broken' : PLAIN(p)) }],
    ['a path that leads outside the repo', A(), { realPath: () => null }],
    ['a link to a file that still asks', A(), { realPath: (p: string) => (p === GUARD ? 'plugin/hooks/hooks.json' : p) }],
    ['a link on a branch that is not checked out here', A(), { realPath: (p: string, o?: { branch?: boolean }) => (o?.branch ? null : p) }],
  ] as [string, Task, Record<string, unknown>][])('no review-grant: %s', (_label, task, more) => {
    expect(GD.grantDecision(task, GUARD, { ...ctx, ...more }).decision).toBe('ask');
  });

  // A ban counts for the bare name and for each folder above the file; the last column is what the rule says.
  it.each([
    ['its bare name', 'Do not touch hook-write-guard.mjs.', 'ask'],
    ['its bare name in backticks', 'Do not touch `hook-write-guard.mjs`.', 'ask'],
    ['its folder', `Do not touch ${O}/.`, 'ask'],
    ['its folder without the last slash', `Do not touch ${O}.`, 'ask'],
    ['the top folder', 'Do not touch plugin/.', 'ask'],
    ['the end of its folder', 'Do not touch scripts/orchestrator/.', 'ask'],
    ['its folder as a glob', `Do not touch ${O}/**.`, 'ask'],
    ['a glob on its name', 'Do not touch hook-*.mjs.', 'ask'],
    ['the folder by a word', 'Do not touch the orchestrator folder.', 'ask'],
    ['its folder in a list', 'Do not touch docs/, tests/ or plugin/scripts/.', 'ask'],
    ['its bare name, and a bare use of the same name', 'Fix hook-write-guard.mjs. Do not touch hook-write-guard.mjs.', 'ask'],
    ['its folder, but the mission names this very path', `Change ${GUARD}. Do not touch plugin/.`, 'grant'],
    ['another file name', 'Do not touch hook-read-guard.mjs.', 'grant'],
    ['another folder', 'Do not touch docs/ or lib/approval/.', 'grant'],
    ['a longer folder name', 'Do not touch plugin2/ or myscripts/orchestrator/.', 'grant'],
    ['only what is outside its folder', 'Do not edit files outside plugin/.', 'grant'],
    ['a plain word that is a folder name too', 'Do not touch the orchestrator.', 'grant'],
    ['nothing: the folder is only named', 'Look at plugin/ and hook-write-guard.mjs.', 'grant'],
  ])('a ban on %s', (_label, text, decision) => {
    expect(GD.grantDecision(A({ mission: `Fix the board. ${text}` }), GUARD, ctx).decision).toBe(decision);
    // The same words in a mission file and in a bonus line.
    expect(GD.grantDecision(A({ mission: 'plans/m.md' }), GUARD, { ...ctx, readMission: () => `Fix the board.\n${text}` }).decision).toBe(decision);
    expect(GD.grantDecision(A({ bonus: [{ text }] }), GUARD, ctx).decision).toBe(decision);
  });

  it('an auth file the mission names is a review-grant, unless its folder is banned; receive names it', () => {
    const auth = `${O}/lib/authSession.js`;
    const wide = { ...ctx, protectedPaths: [...STANDARD, 'plugin/'] };
    const t = A({ mission: `Change ${auth}.` });
    const d = GD.grantDecision(t, auth, wide);
    expect(d).toMatchObject({ decision: 'grant', rule: 'review-grant' });
    const grants = GD.reviewGrants({ ...t, remarks: [OFA.grantedRemark([{ path: auth, reason: d.reason }])] }, []);
    expect(grants).toEqual([{ path: auth, reason: d.reason }]);
    expect(GD.reviewGrantBrief(grants)).toMatch(/authSession\.js\. For each file, say if the change weakens .* an access rule/);
    expect(GD.grantDecision(A({ mission: 'Change authSession.js. Do not touch lib/.' }), auth, wide).decision).toBe('ask');
  });

  it('a mission file that can be read grants, and a file another active task holds stays refused', () => {
    expect(GD.grantDecision(A({ mission: 'plans/m.md' }), GUARD, { ...ctx, readMission: () => 'Fix the findings.' }).decision).toBe('grant');
    const tasks = [{ id: 'B-1', status: 'running', owned_files: [GUARD] }];
    expect(GD.grantDecision(A(), GUARD, { ...ctx, tasks })).toMatchObject({ decision: 'refuse', rule: 'other-task' });
  });

  it('repoRealPath: a plain path is itself, a folder link gives the real path, one out of the repo gives null', () => {
    const root = path.join(emptyProject, 'links');
    const out = path.join(emptyProject, 'outside');
    fs.mkdirSync(path.join(root, 'lib', 'approval'), { recursive: true });
    fs.mkdirSync(out, { recursive: true });
    fs.symlinkSync(path.join(root, 'lib', 'approval'), path.join(root, 'lib', 'easy'), 'junction');
    fs.symlinkSync(out, path.join(root, 'lib', 'away'), 'junction');
    const roots = { main: root, tree: root };
    const real = GD.repoRealPath(null, { roots });
    expect(real('lib/new.js')).toBe('lib/new.js');
    expect(real('lib/easy/x.js')).toBe('lib/approval/x.js');
    expect(real('lib/away/x.js')).toBeNull();
    // On the task's own branch, not checked out here: a link (120000) or a submodule (160000) on the way is unknown.
    const onBranch = (modes: string) => GD.repoRealPath({ branch: 'queue/GA-1' }, { roots, lsTree: () => modes })('lib/new.js', { branch: true });
    expect(onBranch('040000 tree aa\tlib\x00100644 blob bb\tlib/new.js\0')).toBe('lib/new.js');
    expect(onBranch('040000 tree aa\tlib\x00120000 blob bb\tlib/new.js\0')).toBeNull();
    expect(onBranch('120000 blob bb\tlib/other.js\x00')).toBe('lib/new.js');
    expect(GD.repoRealPath({ branch: 'queue/GA-1' }, { roots, lsTree: () => { throw new Error('git'); } })('lib/new.js', { branch: true })).toBeNull();
  });

  describe('REVIEW-GATE-GRANT-1: a link to a review-grant file gets the answer of the file itself', () => {
    const LINK = 'src/easy.mjs';
    const to = (target: string) => ({ ...ctx, realPath: (p: string) => (p === LINK ? target : p) });

    it('a free name that links to one is a review-grant that names the target, never free', () => {
      expect(GD.grantDecision(A(), LINK, ctx)).toMatchObject({ decision: 'grant', rule: 'free' });
      const d = GD.grantDecision(A(), LINK, to(GUARD));
      expect(d).toMatchObject({ decision: 'grant', rule: GD.grantDecision(A(), GUARD, ctx).rule });
      expect(d.rule).toBe('review-grant');
      expect(d.reason).toMatch(new RegExp(`^review-grant: a link to ${GUARD}: `));
      expect(GD.isAutoGrant(d)).toBe(true);
      expect(GD.reviewGrants(A({ remarks: [OFA.grantedRemark([{ path: LINK, reason: d.reason }])] }), [])).toEqual([{ path: LINK, reason: d.reason }]);
    });

    it('the target asks, or the link asks by its own name: the link asks', () => {
      expect(GD.grantDecision(A({ mission: `Fix the board. Do not touch ${GUARD}.` }), LINK, to(GUARD)).decision).toBe('ask');
      const linked = { ...ctx, realPath: (p: string, o?: { branch?: boolean }) => (p === LINK ? GUARD : o?.branch ? null : p) };
      expect(GD.grantDecision(A(), GUARD, linked).decision).toBe('ask');
      expect(GD.grantDecision(A(), LINK, linked).decision).toBe('ask');
      const env = { ...ctx, realPath: (p: string) => (p === '.env' ? GUARD : p) };
      expect(GD.grantDecision(A(), '.env', env)).toEqual(GD.grantDecision(A(), '.env', ctx));
    });

    it('a link to a free file, and one whose target cannot be read, are decided as before', () => {
      expect(GD.grantDecision(A(), LINK, to('src/other.js'))).toMatchObject({ decision: 'grant', rule: 'free' });
      expect(GD.grantDecision(A(), LINK, { ...ctx, realPath: () => null })).toMatchObject({ decision: 'ask', rule: 'link' });
    });

    it('on the disk: add-files records it, a plain file next to it is free, and a link to nothing asks', () => {
      const hooks = path.join(emptyProject, ...O.split('/'));
      fs.mkdirSync(hooks, { recursive: true });
      fs.mkdirSync(path.join(emptyProject, 'web'), { recursive: true });
      fs.symlinkSync(hooks, path.join(emptyProject, 'web', 'easy'), 'junction');
      fs.symlinkSync(path.join(emptyProject, 'gone'), path.join(emptyProject, 'web', 'lost'), 'junction');
      const files = ['web/easy/hook-write-guard.mjs', 'web/plain.js'];
      const plan = OFA.addFilesPlan(A(), files, { protectedPaths: STANDARD, autoGrant: AA.grantFor(A(), ctx) });
      expect(plan.add).toEqual(files);
      expect(plan.refused).toEqual([]);
      expect(plan.granted).toEqual([{ path: files[0], reason: expect.stringMatching(/^review-grant: a link to .*hook-write-guard\.mjs/) }]);
      expect(GD.grantDecision(A(), 'web/lost/x.js', ctx)).toMatchObject({ decision: 'ask', rule: 'link' });
    });

    describe('a link that is only on the task\'s branch, not checked out here', () => {
      const task = A({ branch: 'queue/GA-1' });
      const decide = (links: Record<string, string | null>, o: { mode?: string; lsTree?: () => string } = {}) => {
        const lsTree = (_root: string, _branch: string, steps: string[]) => steps.filter((x) => x in links).map((x) => `${o.mode ?? '120000'} blob aa\t${x}\0`).join('');
        const roots = { main: emptyProject, tree: emptyProject };
        const realPath = GD.repoRealPath(task, { roots, lsTree: o.lsTree ?? lsTree, linkText: (_root: string, _branch: string, p: string) => links[p] });
        return GD.grantDecision(task, 'src/dir/easy.mjs', { ...ctx, realPath });
      };
      const unknown = { decision: 'grant', rule: 'review-grant', reason: expect.stringMatching(/^review-grant: .*could not be followed inside the repo/) };

      it('is read there: a file link, a folder link and a link to a link', () => {
        const wanted = { decision: 'grant', rule: 'review-grant', reason: expect.stringContaining(`a link to ${GUARD}: `) };
        expect(decide({ 'src/dir/easy.mjs': `../../${GUARD}` })).toMatchObject(wanted);
        expect(decide({ 'src/dir': '../src/two', 'src/two/easy.mjs': `../../${GUARD}` })).toMatchObject(wanted);
      });

      it('is read there however the text spells it: backslashes, an absolute path in the repo, another case (cicd-RV133)', () => {
        const root = emptyProject.replace(/\\/g, '/');
        for (const text of [`..\\..\\${GUARD.replace(/\//g, '\\')}`, `${root}/${GUARD}`, `${emptyProject}${path.sep}${GUARD}`, `${root}//${GUARD}`, `../../${GUARD.toUpperCase()}`])
          expect(decide({ 'src/dir/easy.mjs': text }), text).toMatchObject({ decision: 'grant', rule: 'review-grant' });
        // A folder whose name only starts like the repo's is outside it.
        expect(decide({ 'src/dir/easy.mjs': `${root}-two/${GUARD}` })).toMatchObject(unknown);
      });

      it('one that points at a file the owner would be asked about is logged for reviewer-security, with no new question (cicd-RV133)', () => {
        for (const target of ['.env', 'CLAUDE.md'])
          expect(decide({ 'src/dir/easy.mjs': `../../${target}` }), target).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringMatching(/^review-grant: a link to .*needs the owner's yes/) });
      });

      it.each([
        ['no link', {}, {}],
        ['a link to a free file', { 'src/dir/easy.mjs': 'other.js' }, {}],
      ] as [string, Record<string, string | null>, object][])('%s stays free, as before', (_label, links, o) => {
        expect(decide(links, o)).toMatchObject({ decision: 'grant', rule: 'free' });
      });

      // cicd-RV134: a spelling of an in-repo path the reader does not know looks like one outside the repo, so none is unlogged.
      it.each([
        ['a long-path spelling of a path in the repo', { 'src/dir/easy.mjs': `\\\\?\\${emptyProject}\\${GUARD}` }, {}],
        ['a target that cannot be read', { 'src/dir/easy.mjs': null }, {}],
        ['a target outside the repo', { 'src/dir/easy.mjs': '../../../x.js' }, {}],
        ['an absolute target', { 'src/dir/easy.mjs': '/etc/x.js' }, {}],
        ['a link to itself', { 'src/dir/easy.mjs': 'easy.mjs' }, {}],
        ['a submodule', { 'src/dir': GUARD }, { mode: '160000' }],
        ['a git that fails', {}, { lsTree: () => { throw new Error('git'); } }],
      ] as [string, Record<string, string | null>, object][])('%s is logged for reviewer-security, with no new question', (_label, links, o) => {
        expect(decide(links, o)).toMatchObject(unknown);
      });

      describe.each([
        ['follow-on-test', 'src/__tests__/a.test.js', 'follow-on', {}],
        ['tests-only', 'src/__tests__/helpers/seed.js', 'follow-on', {}],
        ['a protected file that is plausible', `${O}/cli/doctorRepo.mjs`, 'plausible', {}],
        ['a baseline of an owned guard', `${O}/lib/x.baseline.json`, 'baseline-guard', { owned_files: [`${O}/lib/x.js`] }],
        ['named by an owner-approved task', `${O}/lib/approval/x.js`, 'owner-approved', { mission: `Fix ${O}/lib/approval/x.js.`, approved_by: 'owner', approved: '2026-12-22T00:00:00.000Z' }],
        ['a small text edit', 'CLAUDE.md', 'text-edit', { mission: 'Point CLAUDE.md at the new page.' }, { diff: 'diff --git a/CLAUDE.md b/CLAUDE.md\nindex 1111111..2222222 120000\n--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -1 +1 @@\n-one.md\n+two.md\n' }],
      ] as [string, string, string, Task, object?][])('a link whose own name is granted as %s', (_label, name, rule, extra, more = {}) => {
        const t = A({ branch: 'queue/GA-1', ...extra });
        const up = '../'.repeat(name.split('/').length - 1);
        const at = (target: string | null | undefined, broken = false) => {
          const reads: string[] = [];
          const lsTree = (_root: string, _branch: string, steps: string[]) => {
            reads.push(steps[steps.length - 1]);
            if (broken) throw new Error('git');
            return target !== undefined && steps.includes(name) ? `120000 blob aa\t${name}\0` : '';
          };
          const realPath = GD.repoRealPath(t, { roots: { main: emptyProject, tree: emptyProject }, lsTree, linkText: () => target });
          return { d: GD.grantDecision(t, name, { ...ctx, ...more, realPath }), reads };
        };

        it('is a review-grant when it points at a review-grant file', () => {
          expect(at(up + GUARD).d).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringContaining(`a link to ${GUARD}: `) });
        });

        it('is a review-grant when it points at a file the owner would be asked about', () => {
          expect(at(`${up}.env`).d).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringContaining('a link to .env: ') });
        });

        it('keeps its grant, with one git read, when it is no link or points elsewhere in the repo', () => {
          const plain = at(undefined);
          expect(plain.d).toMatchObject({ decision: 'grant', rule });
          expect(plain.reads).toEqual([name]);
          expect(at(`${up}src/other.js`).d).toEqual(plain.d);
        });

        it('is a review-grant when it cannot be read or leads out of the repo: never a new question (cicd-RV134)', () => {
          for (const other of [at(null), at('/etc/x.js'), at(undefined, true)]) expect(other.d).toMatchObject(unknown);
        });
      });
    });
  });

  it('receive: the changed files the rule grants now count too, and the brief names the files and the tests', () => {
    const t = A({ status: 'review' });
    const grants = GD.reviewGrants(t, [GUARD, 'src/a.js', `${O}/cli/doctorRepo.mjs`, 'eslint-rules/x.test.mjs'], { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { ...ctx }) });
    expect(grants.map((g: { path: string }) => g.path)).toEqual([GUARD, 'eslint-rules/x.test.mjs']);
    const brief = GD.reviewGrantBrief(grants);
    expect(brief).toContain(GUARD);
    expect(brief).toMatch(/In the test files \(eslint-rules\/x\.test\.mjs\), compare the removed and changed assertions, and say if the test was bent/);
    expect(GD.reviewGrantBrief([grants[0]])).not.toContain('assertions');
    expect(GD.reviewGrantBrief([])).toBeNull();
    expect(GD.reviewGrantBrief(null)).toMatch(/could not name them. Read the whole diff/);
  });
});

describe('ASK-LESS-1: a sentence that only describes something gives no question', () => {
  const O = 'plugin/scripts/orchestrator';
  const ctx = { protectedPaths: WIDE, config: {}, readText: PLAIN };
  const agreed = (mission: string, extra: Task = {}) => T({ id: 'AL-1', mission, owned_files: ['src/a.js'], ...extra });
  const decide = (mission: string, p: string, extra: Task = {}) => GD.grantDecision(agreed(mission, extra), p, ctx);
  const HOOKS = `${O}/usage/hooks.txt`;
  const NAMES = 'Fix the refusal text: usage/hooks.txt:24, do not name the new refusal.';
  const OUTSIDE = 'Check that unpacking never writes outside the plugin folder.';

  it('acceptance 2: the two sentences of 24.12 give no question', () => {
    expect(decide(NAMES, HOOKS).decision).toBe('grant');
    expect(decide(OUTSIDE, `${O}/lib/hookSetup.js`).decision).toBe('grant');
    expect(GD.forbidsChange(agreed(OUTSIDE), `${O}/lib/hookSetup.js`)).toBe(false);
    // Under a title without an end mark, also by the bare file name.
    for (const text of [NAMES, 'hooks.txt:24, do not name the new refusal.']) expect(GD.forbidsChange(agreed(text, { title: 'Shorter refusals' }), HOOKS), text).toBe(false);
    for (const said of ['outside of the plugin directory', "outside the 'plugin' folder", 'outside plugin/'])
      expect(GD.forbidsChange(agreed(`Never write ${said}.`), `${O}/lib/hookSetup.js`), said).toBe(false);
  });

  it('acceptance 3: a real ban on the file, its bare name or its folder still asks', () => {
    const p = `${O}/lib/hookSetup.js`;
    for (const text of [
      `Do not name or change ${p}.`, 'Do not name or change hookSetup.js.', 'Do not print hookSetup.js, and edit nothing in it.', 'Never write in the plugin folder.',
      'Do not mention hookSetup.js\nor touch it.', 'Do not name hookSetup.js / zap it.', 'Keep hookSetup.js unchanged, do not name it.', 'Never write outside the docs folder or in the plugin folder.', 'Never edit inside the plugin folder.',
    ]) {
      expect(GD.forbidsChange(agreed(text), p), text).toBe(true);
      expect(decide(text, p).decision, text).toBe('ask');
    }
  });

  // Built at run time: the names of the file kinds the owner alone gives away.
  it.each([
    ['a CI file','.github/workflows/ci.yml'],
    ['a secret', 'config/secrets.json'],
    ['an env file', 'config/.env'],
    ['the queue config', 'queue.config.json'],
    ['settings.json', '.claude/settings.json'],
  ])('acceptance 6: %s is never granted by such a sentence, also in a mission the owner approved', (_label, p) => {
    const owner = { approved_by: 'owner', approved: '2026-12-24T00:00:00.000Z' };
    for (const extra of [{}, owner])
      for (const text of [NAMES, OUTSIDE, `Do not print ${p}.`, `Do not name ${p} in the log.`, `Never write outside the plugin folder, and do not show ${p}.`])
        expect(decide(text, p, extra).decision, text).toBe('ask');
    // As before: named by its path in a plain sentence of an owner-approved mission.
    if (p.includes('/')) expect(decide(`Change ${p}.`, p, owner)).toMatchObject({ decision: 'grant', rule: 'owner-approved' });
  });

  it('an auth file named only in such a sentence is not granted as named', () => {
    expect(decide(`Do not print ${O}/lib/authSession.js.`, `${O}/lib/authSession.js`).decision).toBe('ask');
  });
});

describe('call site: the start and fill question (startChecks)', () => {
  /** The named files the decision leaves to the owner. */
  const needsOwner = (task: object, files: string[], o: object = {}): string[] =>
    GD.splitNamed(task, files, { config: { protectedPaths: STANDARD }, tasks: [], protectedPaths: STANDARD, ...o }).ask;

  it('a folder word in a mission (Plugin, plugin/, tests, docs) never raises an owned-files question', () => {
    const t = { id: 'GF-2', class: 'K', owned_files: ['src/a.js'], mission: 'Fix Plugin, plugin/, tests, docs, migrations/ and scripts/orchestrator so they work.' };
    expect(SC.protectedNamedPaths(t, STANDARD)).toEqual([]);
    expect(SC.protectedNamedPaths(t, WIDE)).toEqual([]);
    const lines: string[] = SC.warningLines(t, { config: { protectedPaths: WIDE } });
    expect(lines.some((l) => l.startsWith('OWNER QUESTION'))).toBe(false);
  });

  it('an extensionless file inside a protected folder (.husky/pre-commit, .github/CODEOWNERS) is still a question (review L2)', () => {
    const t = { id: 'GF-4', class: 'K', owned_files: ['src/a.js'], mission: 'Change .husky/pre-commit and .github/CODEOWNERS.' };
    expect(SC.protectedNamedPaths(t, STANDARD)).toEqual(['.husky/pre-commit', '.github/CODEOWNERS']);
  });

  it('GRANT-TIER-1: start and fill ask nothing for a named file, plausible or hard-list; the decision itself is unchanged', () => {
    const plain = { id: 'GF-3', class: 'K', owned_files: ['src/a.js'], mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs.' };
    expect(SC.warningLines(plain, { config: { protectedPaths: STANDARD } }).some((l: string) => l.startsWith('OWNER QUESTION'))).toBe(false);
    const hard = { ...plain, mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs and .github/workflows/ci.yml.' };
    expect(SC.warningLines(hard, { config: { protectedPaths: STANDARD } }).some((l: string) => l.startsWith('OWNER QUESTION'))).toBe(false);
    // Receive asks from the diff; the decision for the named files is the same as before.
    expect(needsOwner(hard, SC.protectedNamedPaths(hard, STANDARD))).toEqual(['.github/workflows/ci.yml']);
  });

  it('a named file another active task owns, or a hotspot, is refused, not asked (review L1, round 2)', () => {
    const hard = { id: 'GF-3', class: 'K', status: 'running', owned_files: ['src/a.js'], mission: 'Change .github/workflows/ci.yml.' };
    const files = ['.github/workflows/ci.yml'];
    expect(needsOwner(hard, files)).toEqual(files);
    expect(needsOwner(hard, files, { tasks: [{ id: 'B-1', status: 'running', owned_files: files }] })).toEqual([]);
    expect(needsOwner(hard, files, { isHotspot:(p: string) => p === '.github/workflows/ci.yml' })).toEqual([]);
  });
});
