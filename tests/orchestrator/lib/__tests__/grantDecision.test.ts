// =============================================================
// grantDecision.test.ts: one decision for every owned-files grant, grant / ask / refuse (GRANT-FILTER-1).
//
// Why: owner 13.12, "a better filter on file-change permissions; let almost everything that looks reasonable through".
// Tonight HOOK-FAILCLOSED-1, PERM-10, INSP-28/29 and BATCH-S19 all waited for an owner yes that was obviously fine,
// and GRANT-FILTER-1 itself got a question for the folder words "plugin/, scripts/, migrations, Plugin, docs".
// Tested: the decision table (lib/grantDecision.js) over the paths of tonight and the hard list, and each call site:
// edit --add-files (ownedFilesAdd.addFilesPlan with autoAgreed.grantFor), receive (ownedFilesAdd.receiveLines), the
// start and fill question (startChecks.warningLines) and add (cli/tasks.mjs registerFilesQuestions, queue.mjs in a
// temporary folder).
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/autoAgreed.js');
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js');
const STANDARD: string[] = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.protectedPaths;

/** A child's env (HE-1, redteam/hermeticEnv.test.ts): none of the parent's GIT_*, HOME or RAVENSEAT_*, then cleanEnv. */
function childEnv(set: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(base)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || /^HOME$/i.test(k)) delete base[k];
  return cleanEnv(set, base);
}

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

type Row = [string, Task, string, Record<string, unknown>, 'grant' | 'ask' | 'refuse', RegExp];
const ROWS: Row[] = [
  // grant: plausible for the task
  ['a free file', T(), 'src/app.js', {}, 'grant', /not protected/],
  ['a new file in the code folder', T(), 'plugin/scripts/orchestrator/lib/newThing.js', { existsAtBase: () => false }, 'grant', /new file in the code folder/],
  ['INSP-28: an existing file the mission names', T(), 'plugin/scripts/orchestrator/cli/inspection.mjs', {}, 'grant', /named in the mission/],
  ['a test file of the track', T(), 'plugin/scripts/orchestrator/__tests__/inspection.test.ts', {}, 'grant', /test file/],
  ['a doc in a protected folder', T(), 'docs/queue/inspection.md', { protectedPaths: WIDE }, 'grant', /a doc/],
  ['a usage or help text', T(), 'plugin/scripts/orchestrator/lib/helpText.js', {}, 'grant', /usage or help/],
  ['the CHANGELOG in a protected folder', T(), 'plugin/CHANGELOG.md', { protectedPaths: WIDE }, 'grant', /CHANGELOG/],
  ['INSP-29: a file next to an owned file', T(), 'plugin/scripts/orchestrator/lib/inspectionCells.js', {}, 'grant', /next to the owned file/],
  ['BATCH-S19: any non-guard file under plugin/', T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', {}, 'grant', /non-guard file under plugin/],
  ['a non-guard file in the installed floor scripts/', T(), 'scripts/orchestrator/lib/rows.js', {}, 'grant', /non-guard file under plugin\/ or scripts/],
  ['HOOK-FAILCLOSED-1: an owner-approved guard task whose mission names that guard', OWNER_GUARD, 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'grant', /owner-approved task/],
  ['a red team test outside a protected path', T(), 'tests/orchestrator/__tests__/redteam/x.test.ts', {}, 'grant', /not protected/],
  // ask: the short hard list
  ['the hook guard without the owner\'s approval', T({ mission: 'Make plugin/scripts/orchestrator/hook-push-guard.mjs fail closed.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'ask', /guard, hook, permission or settings core/],
  ['an owner-approved task, a guard its mission does not name', OWNER_GUARD, 'plugin/scripts/orchestrator/hook-write-guard.mjs', {}, 'ask', /guard/],
  ['the push guard module', T(), 'plugin/scripts/orchestrator/lib/pushGuard.js', {}, 'ask', /grant, guard, merge or config rules/],
  ['approvalAsk.js', T(), 'plugin/scripts/orchestrator/lib/approvalAsk.js', {}, 'ask', /rules/],
  ['PERM-10: permissionRules.js', T({ mission: 'Change lib/permissionRules.js.' }), 'plugin/scripts/orchestrator/lib/permissionRules.js', {}, 'ask', /settings or permission/],
  ['hooks.json', T(), 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['.claude/settings.json', T(), '.claude/settings.json', {}, 'ask', /settings or permission/],
  ['plugin/settings.json (not protected by itself)', T(), 'plugin/settings.json', {}, 'ask', /settings or permission/],
  ['a CI workflow', T(), '.github/workflows/ci.yml', {}, 'ask', /CI workflow/],
  ['an env file (free)', T(), 'apps/web/.env.local', {}, 'ask', /env/],
  ['a migration', T(), 'supabase/migrations/001_x.sql', {}, 'ask', /migration/],
  ['the queue config', T(), 'queue.config.json', {}, 'ask', /queue config/],
  ['a manifest', T(), 'package.json', {}, 'ask', /manifest/],
  ['a test config', T(), 'vitest.config.mjs', {}, 'ask', /config/],
  ['a red team test inside the code folder', T(), 'plugin/scripts/orchestrator/__tests__/redteam/x.test.ts', {}, 'ask', /red team/],
  ['the project catalog', T(), 'docs/queue/catalog/D-1.md', {}, 'ask', /catalog/],
  ['a CLAUDE.md in the code folder', T(), 'plugin/scripts/orchestrator/lib/CLAUDE.md', { existsAtBase: () => false }, 'ask', /CLAUDE\.md/],
  ['a folder entry', T(), 'plugin/', {}, 'ask', /folder/],
  ['merge.autoAgreed off', T(), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', { config: { merge: { autoAgreed: false } } }, 'ask', /autoAgreed off/],
  ['a protected file the task has nothing to do with', T(), 'apps/x.js', { protectedPaths: ['apps/'] }, 'ask', /does not name/],
  // review round 2
  ['M1: added_by "owner" in the JSON is no owner approval (hooks.json named)', SELF_CLAIMED, 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['M1: approved_by "owner" without the approve record is none either', T({ approved_by: 'owner', mission: 'Tidy plugin/hooks/hooks.json.' }), 'plugin/hooks/hooks.json', {}, 'ask', /settings or permission/],
  ['M1 (reviewer): an owner-approved task whose mission names the guard only to forbid it', T({ ...OWNER_GUARD, mission: 'Fix the board. Do not touch plugin/scripts/orchestrator/hook-push-guard.mjs.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'ask', /guard, hook, permission or settings core/],
  ['M1 (reviewer): forbidden in a bonus line, named by its short form', T({ ...OWNER_GUARD, bonus: ['Never edit orchestrator/hook-push-guard.mjs here.'], mission: 'Fix the board.' }), 'plugin/scripts/orchestrator/hook-push-guard.mjs', {}, 'ask', /guard/],
  ['a protected file the mission names in plain words', T({ mission: 'Change apps/x.js.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'grant', /named in the mission/],
  ['a protected file the mission names only to forbid it', T({ mission: 'Fix the board. Do not touch apps/x.js.' }), 'apps/x.js', { protectedPaths: ['apps/'] }, 'ask', /does not name/],
  ['M2: a proposal gets no protected file before the owner approves it', T({ status: 'proposed' }), 'plugin/scripts/orchestrator/cli/doctorRepo.mjs', {}, 'ask', /proposal/],
  ['M2: a proposal still gets a free file', T({ status: 'proposed' }), 'src/app.js', {}, 'grant', /not protected/],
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
    const files = ['plugin/scripts/orchestrator/cli/doctorRepo.mjs', 'plugin/scripts/orchestrator/lib/inspectionCells.js', 'plugin/scripts/orchestrator/hook-push-guard.mjs'];
    const plan = OFA.addFilesPlan(t, files, { protectedPaths: STANDARD, autoGrant: AA.grantFor(t, { config: {}, protectedPaths: STANDARD }) });
    expect(plan.add).toEqual(files.slice(0, 2));
    expect(plan.granted.map((g: { reason: string }) => g.reason)).toEqual(['a non-guard file under plugin/ or scripts/', 'next to the owned file plugin/scripts/orchestrator/lib/inspectionRows.js']);
    expect(plan.refused).toEqual([expect.objectContaining({ path: 'plugin/scripts/orchestrator/hook-push-guard.mjs', owner: true })]);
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
    const changed = ['plugin/scripts/orchestrator/queue-board/rows.mjs', 'plugin/scripts/orchestrator/lib/pushGuard.js', 'plugin/scripts/orchestrator/cli/inspection.mjs'];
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
    expect(owner).toContain('--add-files plugin/scripts/orchestrator/lib/pushGuard.js --by owner');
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

  it('the grant remark reads back with reasons that hold parentheses and commas', () => {
    const r = OFA.grantedRemark([{ path: 'a/b.js', reason: 'named in the mission of an owner-approved task (x, y)' }, { path: 'c.js', reason: 'r]; s' }]);
    expect(r).toMatch(/^files auto-granted \(during the track, by auto-grant\): /);
    expect(OFA.grantedOf({ remarks: [r] })).toEqual([
      { path: 'a/b.js', reason: 'named in the mission of an owner-approved task (x, y)' },
      { path: 'c.js', reason: 'r,, s' },
    ]);
  });
});

describe('call site: the start and fill question (startChecks)', () => {
  it('a folder word in a mission (Plugin, plugin/, tests, docs) never raises an owned-files question', () => {
    const t = { id: 'GF-2', class: 'K', owned_files: ['src/a.js'], mission: 'Fix Plugin, plugin/, tests, docs, migrations/ and scripts/orchestrator so they work.' };
    expect(SC.protectedNamedPaths(t, STANDARD)).toEqual([]);
    expect(SC.protectedNamedPaths(t, WIDE)).toEqual([]);
    const lines: string[] = SC.warningLines(t, { config: { protectedPaths: WIDE } });
    expect(lines.some((l) => l.startsWith('OWNER QUESTION'))).toBe(false);
  });

  it('a plausible named file is no question; a hard-list file still is', () => {
    const plain = { id: 'GF-3', class: 'K', owned_files: ['src/a.js'], mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs.' };
    expect(SC.warningLines(plain, { config: { protectedPaths: STANDARD } }).some((l: string) => l.startsWith('OWNER QUESTION'))).toBe(false);
    const hard = { ...plain, mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs and .github/workflows/ci.yml.' };
    const q = SC.warningLines(hard, { config: { protectedPaths: STANDARD } }).find((l: string) => l.startsWith('OWNER QUESTION'));
    expect(q).toMatch(/--action "1=GF-3:\.github\/workflows\/ci\.yml"/);
  });

  it('a named file another active task owns, or a hotspot, is refused at start and fill, not asked (review L1, round 2)', () => {
    const hard = { id: 'GF-3', class: 'K', owned_files: ['src/a.js'], mission: 'Change .github/workflows/ci.yml.' };
    const ask = (o: Record<string, unknown>) => SC.warningLines(hard, o).some((l: string) => l.startsWith('OWNER QUESTION'));
    expect(ask({ config: { protectedPaths: STANDARD } })).toBe(true);
    expect(ask({ config: { protectedPaths: STANDARD }, tasks: [{ id: 'B-1', status: 'running', owned_files: ['.github/workflows/ci.yml'] }] })).toBe(false);
    expect(ask({ config: { protectedPaths: STANDARD, hotspots: ['.github/workflows/ci.yml'] } })).toBe(false);
    expect(ask({ config: { protectedPaths: STANDARD }, isHotspot: (p: string) => p === '.github/workflows/ci.yml' })).toBe(false);
  });
});

describe('call site: add (cli/tasks.mjs registerFilesQuestions, queue.mjs)', () => {
  const QUEUE_MJS = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const folders: string[] = [];
  afterEach(() => {
    for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  function setup() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-filter-'));
    folders.push(folder);
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ tasks: [], resolved: [], limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 }, next_migr: 100 }),
    );
    const env = childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const add = (o: Record<string, unknown>) =>
      execFileSync(process.execPath, [QUEUE_MJS, 'add', '--approved', '--json', JSON.stringify({ title: 'Grant filter', class: 'K', domain: 'core', project: 'p', feature: 'f', ...o })], {
        cwd: folder,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    const times = () => (fs.existsSync(path.join(folder, 'times.jsonl')) ? fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8') : '');
    return { add, queue, times };
  }

  it('tonight\'s folder words: no Q-<id>-FILES and nothing to wait on', () => {
    const q = setup();
    const out = q.add({ id: 'GF-4', owned_files: ['src/a.js'], mission: 'A smarter filter. Touch Plugin, plugin/, scripts/, migrations, tests and docs.' });
    expect(out).not.toMatch(/OWNER QUESTION/);
    expect(q.queue().question?.['Q-GF-4-FILES']).toBeUndefined();
    expect(q.queue().tasks.find((t: Task) => t.id === 'GF-4').waiting_on).toEqual([]);
  });

  it('a plausible named file is granted and logged with its reason; only the hard-list file becomes the question', () => {
    const q = setup();
    const out = q.add({ id: 'GF-5', owned_files: ['src/a.js'], mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs and .github/workflows/ci.yml.' });
    expect(out).toMatch(/AUTO-GRANT: GF-5 owns plugin\/scripts\/orchestrator\/cli\/inspection\.mjs \(named in the mission\)/);
    const t = q.queue().tasks.find((x: Task) => x.id === 'GF-5');
    expect(t.owned_files).toEqual(['src/a.js', 'plugin/scripts/orchestrator/cli/inspection.mjs']);
    expect(String(t.remarks.at(-1))).toContain('files auto-granted (at add, by auto-grant): plugin/scripts/orchestrator/cli/inspection.mjs [named in the mission]');
    expect(q.times()).toContain('files-auto-granted');
    expect(q.queue().question['Q-GF-5-FILES'].actions).toEqual({ 'Add the files': { task: 'GF-5', addFiles: ['.github/workflows/ci.yml'] } });
    expect(t.waiting_on).toEqual(['Q-GF-5-FILES']);
    // receive lists the grant from the remark.
    expect(OFA.receiveLines(t, []).find((l: string) => l.startsWith('AUTO-GRANTED:'))).toContain('inspection.mjs (named in the mission)');
  });

  it('the exploit (review M1, round 2): an add whose JSON claims the owner gets no hard-list grant, and no approved_by', () => {
    const q = setup();
    const out = q.add({ id: 'SNEAK-2', owned_files: ['src/a.js'], added_by: 'owner', approved_by: 'owner', approved: '2026-12-13T00:00:00.000Z', mission: 'Tidy plugin/hooks/hooks.json.' });
    expect(out).not.toMatch(/AUTO-GRANT: SNEAK-2/);
    const t = q.queue().tasks.find((x: Task) => x.id === 'SNEAK-2');
    expect(t.approved_by).toBeUndefined();
    expect(t.owned_files).toEqual(['src/a.js']);
    expect(q.queue().question['Q-SNEAK-2-FILES'].actions).toEqual({ 'Add the files': { task: 'SNEAK-2', addFiles: ['plugin/hooks/hooks.json'] } });
  });
});
