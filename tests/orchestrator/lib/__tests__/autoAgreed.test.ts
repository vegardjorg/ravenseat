// =============================================================
// autoAgreed.test.ts: merge.autoAgreed, agreed work goes on without an owner yes; only push needs the owner
// (AUTO-MERGE-1, lib/autoAgreed.js). The merge itself (partial-auto with the default, refused with false) is tested
// end to end in __tests__/queueMergeResume.test.ts; this file tests the pure rules: the partial mode, the file grants
// through ownedFilesAdd.addFilesPlan and receiveLines, the question refusal, the doctor row and the settings row.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);const AA = require('../../../../plugin/scripts/orchestrator/lib/autoAgreed.js');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const STANDARD = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD;
const RG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

const PROT = ['plugin/scripts/orchestrator/', 'plugin/hooks/', '.github/', 'package.json', 'vitest.config.*'];
const ON = {};
const OFF = { merge: { autoAgreed: false } };
const T = (extra: Record<string, unknown> = {}) => ({
  id: 'A',
  status: 'running',
  title: 'Setting for the merge',
  mission: 'Change merge/afterMerge.mjs:331 and settings/push.js:218; see `lib/queueConfig.js`.',
  owned_files: [],
  ...extra,
});

/** Every test file is there and plain; no guard registry, package.json or tsconfig.json. */
const PLAIN = (p: string) => (p.endsWith('.json') ? null : "import { it } from 'vitest';\n");

describe('the setting', () => {
  it('is on by default in STANDARD, next to partialStop, and has a settings row that is no weakened guard', () => {
    expect(STANDARD.merge.autoAgreed).toBe(true);
    // SEC-EASE-2 (b210c87aa): partialStop is off by default (a PARTIAL is a soft stop, not a hard one).
    expect(STANDARD.merge.partialStop).toBe(false);
    const row = RG.rowFor('merge.autoAgreed');
    expect(row).toBeTruthy();
    expect(row.weakens).toBeFalsy();
    expect(row.explanation).toMatch(/^On: /);
    expect(row.explanation).toMatch(/Push always needs the owner/);
    expect(AA.on({})).toBe(true);
    expect(AA.on(OFF)).toBe(false);
  });

  it('doctor names the value in one INFO row, never a WARN', () => {
    expect(AA.doctorRow(ON)).toMatchObject({ status: 'INFO', name: 'auto-agreed' });
    expect(AA.doctorRow(ON).message).toMatch(/merge\.autoAgreed on.*Push still needs the owner/);
    expect(AA.doctorRow(OFF)).toMatchObject({ status: 'INFO', name: 'auto-agreed' });
    expect(AA.doctorRow(OFF).message).toMatch(/merge\.autoAgreed off/);
  });
});

describe('partialMode: how merge treats a PARTIAL delivery', () => {
  it('agreed work merges as partial-auto by default; false is the stop as before', () => {
    expect(AA.partialMode(ON, T({ status: 'review' }))).toBe('auto');
    expect(AA.partialMode(OFF, T({ status: 'review' }))).toBe('stop');
  });

  it('--allow-partial and merge.partialStop false keep their own labels and log rows', () => {
    expect(AA.partialMode(OFF, T(), { flag: true })).toBe('flag');
    expect(AA.partialMode({ merge: { partialStop: false, autoAgreed: false } }, T())).toBe('off');
    expect(AA.partialLine('A', 'flag')).toMatch(/WARNING: --allow-partial.*partial-overridden/);
    expect(AA.partialLine('A', 'off')).toMatch(/WARNING: merge\.partialStop off/);
    expect(AA.partialLine('A', 'auto')).toMatch(/PARTIAL-AUTO.*"partial-auto".*merge\.partialSplit on.*own task.*A stays in review/);
  });

  it('a task that is not agreed (a proposal, or cancelled) still stops', () => {
    expect(AA.partialMode(ON, T({ status: 'proposed' }))).toBe('stop');
    expect(AA.partialMode(ON, T({ status: 'cancelled' }))).toBe('stop');
    expect(AA.partialMode(ON, null)).toBe('stop');
  });

  it('a task that waits on the owner\'s answer (an open track or owner question) still stops; a closed one does not', () => {
    const open = (code: string) => T({ status: 'review', blocks: [{ code, from: '2026-12-12T00:00:00Z' }] });
    expect(AA.partialMode(ON, open('track-question'))).toBe('stop');
    expect(AA.partialMode(ON, open('owner-question'))).toBe('stop');
    expect(AA.partialMode(ON, open('dependency'))).toBe('auto');
    const closed = T({ status: 'review', blocks: [{ code: 'track-question', from: '2026-12-12T00:00:00Z', to: '2026-12-12T01:00:00Z' }] });
    expect(AA.partialMode(ON, closed)).toBe('auto');
    expect(AA.partialMode(ON, open('track-question'), { flag: true })).toBe('flag');
  });
});

describe('grantReason and addFilesPlan: the track\'s own tests and the files its mission names', () => {
  const plan = (task: Record<string, unknown>, files: string[], config: object = ON, existsAtBase = () => true) =>
    OFA.addFilesPlan(task, files, {
      protectedPaths: PROT,
      existsAtBase,
      autoGrant: AA.grantFor(task, { config, protectedPaths: PROT, readText: PLAIN }),
    });

  it('grants an existing test file and an existing file the mission names, with the reason', () => {
    const r = plan(T(), [
      'plugin/scripts/orchestrator/__tests__/queueMergeResume.test.ts',
      'plugin/scripts/orchestrator/cli/merge/afterMerge.mjs',
      'plugin/scripts/orchestrator/lib/queueConfig.js',
      'plugin/scripts/orchestrator/lib/autoAgreed.js',
    ]);
    expect(r.add).toEqual([
      'plugin/scripts/orchestrator/__tests__/queueMergeResume.test.ts',
      'plugin/scripts/orchestrator/cli/merge/afterMerge.mjs',
      'plugin/scripts/orchestrator/lib/queueConfig.js',
      'plugin/scripts/orchestrator/lib/autoAgreed.js',
    ]);
    // GRANT-AUTO-3: queueConfig.js carries the config rules, so a reviewer checks it; GRANT-ASK-LESS-1: the grant rules too.
    const carries = expect.stringMatching(/^review-grant: a module that carries/);
    expect(r.granted.map((g: { reason: string }) => g.reason)).toEqual(['a test file of the track', 'named in the mission', carries, carries]);
    expect(r.refused).toEqual([]);
  });

  it('a bonus line names a file too', () => {
    const t = T({ mission: 'x', bonus: [{ time: 't', text: 'also cli/runOnce.mjs:134' }] });
    expect(plan(t, ['plugin/scripts/orchestrator/cli/runOnce.mjs']).granted).toHaveLength(1);
  });

  it('refuses a folder and the asked files, the push guard and a red team test are a review-grant; GRANT-FILTER-1 grants an unnamed non-guard file under plugin/', () => {
    const t = T({ mission: 'Change pushGuard.js and the hooks/ folder, plugin/hooks/hooks.json, package.json.' });
    const r = plan(t, [
      'plugin/scripts/orchestrator/lib/doctorRepo.js',
      'plugin/scripts/orchestrator/lib/pushGuard.js',
      'plugin/scripts/orchestrator/__tests__/redteam/approvalAsk.test.ts',
      'plugin/scripts/orchestrator/lib/',
      'plugin/hooks/hooks.json',
      'package.json',
    ]);
    // Owner 13.12 (GRANT-FILTER-1): a file the mission does not name is granted when it is plausible (here: a
    // non-guard file under plugin/), with the reason; before, it was the owner's.
    expect(r.add).toEqual(['plugin/scripts/orchestrator/lib/doctorRepo.js', 'plugin/scripts/orchestrator/lib/pushGuard.js', 'plugin/scripts/orchestrator/__tests__/redteam/approvalAsk.test.ts']);
    expect(r.granted).toEqual([
      { path: 'plugin/scripts/orchestrator/lib/doctorRepo.js', reason: 'a non-guard file under plugin/ or scripts/' },
      { path: 'plugin/scripts/orchestrator/lib/pushGuard.js', reason: expect.stringMatching(/^review-grant: a module that carries/) },
      { path: 'plugin/scripts/orchestrator/__tests__/redteam/approvalAsk.test.ts', reason: expect.stringMatching(/^review-grant: a red team test/) },
    ]);
    expect(r.refused.map((x: { path: string }) => x.path)).toEqual([
      'plugin/scripts/orchestrator/lib/',
      'plugin/hooks/hooks.json',
      'package.json',
    ]);
    expect(r.refused.every((x: { owner: boolean }) => x.owner)).toBe(true);
  });

  it('merge.autoAgreed false: today\'s refusal, the owner adds them', () => {
    const r = plan(T(), ['plugin/scripts/orchestrator/__tests__/queueMergeResume.test.ts', 'plugin/scripts/orchestrator/cli/merge/afterMerge.mjs'], OFF);
    expect(r.add).toEqual([]);
    expect(r.refused).toHaveLength(2);
  });

  it('a file another active task owns or a hotspot is still refused for everyone', () => {
    const p = 'plugin/scripts/orchestrator/cli/merge/afterMerge.mjs';
    const other = { id: 'B', status: 'running', owned_files: [p] };
    const r = OFA.addFilesPlan(T(), [p], { tasks: [other], protectedPaths: PROT, autoGrant: AA.grantFor(T(), { config: ON, protectedPaths: PROT }) });
    expect(r.add).toEqual([]);
    expect(r.refused[0].reason).toMatch(/owned by the active task B/);
    const h = OFA.addFilesPlan(T(), [p], { protectedPaths: PROT, isHotspot: () => true, autoGrant: () => 'x' });
    expect(h.add).toEqual([]);
  });

  it('names: a :line suffix, quotes and a path from a folder on match; a bare file name or word does not (review M1)', () => {
    const t = T({ mission: '"lib/settings/push.js:218-230", `cli/doctor.mjs`, index.js. And merge.' });
    expect(AA.missionNames(t, 'plugin/scripts/orchestrator/lib/settings/push.js')).toBe(true);
    expect(AA.missionNames(t, 'plugin/scripts/orchestrator/cli/doctor.mjs')).toBe(true);
    expect(AA.missionNames(t, 'plugin/scripts/orchestrator/lib/index.js')).toBe(false);
    // Named, but a module that carries the config rules: a review-grant (GRANT-AUTO-3), not a plain one.
    expect(AA.grantReason(t, 'plugin/scripts/orchestrator/lib/settings/push.js', { config: ON, protectedPaths: PROT, readText: PLAIN })).toMatch(/^review-grant:/);
    expect(AA.missionNames(t, 'plugin/scripts/orchestrator/cli/push.js')).toBe(false);
    expect(AA.missionNames(t, 'plugin/scripts/orchestrator/cli/merge.mjs')).toBe(false);
  });
});

describe('receiveLines: what the track may add itself is no owner question', () => {
  it('own tests and mission files get one AUTO-GRANT command without --by owner; the rest stays the owner\'s', () => {
    const t = T();
    const changed = [
      'plugin/scripts/orchestrator/__tests__/queueMergeResume.test.ts',
      'plugin/scripts/orchestrator/cli/merge/afterMerge.mjs',
      'plugin/hooks/hooks.json',
    ];
    const lines = OFA.receiveLines(t, changed, { protectedPaths: PROT, autoGrant: AA.grantFor(t, { config: ON, protectedPaths: PROT, readText: PLAIN }) });
    const auto = lines.find((l: string) => l.startsWith('AUTO-GRANT'));
    expect(auto).toContain('edit A --add-files plugin/scripts/orchestrator/__tests__/queueMergeResume.test.ts,plugin/scripts/orchestrator/cli/merge/afterMerge.mjs');
    expect(auto).not.toContain('--by owner');
    const owner = lines.find((l: string) => l.startsWith('OWNER:'));
    expect(owner).toContain('--add-files plugin/hooks/hooks.json --by owner');
    expect(owner).not.toContain('afterMerge.mjs');
  });

  it('without autoGrant (merge.autoAgreed off) every path is in the owner command, as before', () => {
    const lines = OFA.receiveLines(T(), ['plugin/scripts/orchestrator/cli/merge/afterMerge.mjs'], { protectedPaths: PROT });
    expect(lines.some((l: string) => l.startsWith('AUTO-GRANT'))).toBe(false);
    expect(lines.find((l: string) => l.startsWith('OWNER:'))).toContain('afterMerge.mjs --by owner');
  });
});

describe('OWNED-FILES-AUTO-2: receive reads the delivered branch, with real git', () => {
  it('a test only on the branch is granted, one that imports auth code there is not, whatever the main tree holds', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-grant-branch-'));
    const gitBefore = process.env.QUEUE_GIT;
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: cleanEnvNoGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const write = (p: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
        fs.writeFileSync(path.join(repo, p), text);
      };
      const PLAIN_TEST = "import '../rows';\n";
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'test');
      write('src/__tests__/b.test.ts', PLAIN_TEST);
      git('add', '.');
      git('commit', '-q', '-m', 'start');
      git('switch', '-q', '-c', 'queue/A');
      write('src/__tests__/a.test.ts', PLAIN_TEST);
      write('src/__tests__/b.test.ts', `${PLAIN_TEST}import '../auth/session';\n`);
      write('plugin/scripts/orchestrator/hook-a.mjs', 'export const a = 1;\n');
      git('add', '.');
      // GRANT-AUTO-3: a link that is only on the branch (mode 120000, as git stores one on every system).
      git('update-index', '--add', '--cacheinfo', `120000,${git('rev-parse', ':src/__tests__/a.test.ts').trim()},plugin/scripts/orchestrator/hook-b.mjs`);
      git('commit', '-q', '-m', 'track');
      git('switch', '-q', '-f', 'main');
      process.env.QUEUE_GIT = repo;
      const grant = AA.grantFor(T({ status: 'review', branch: 'queue/A', owned_files: ['src/rows.ts'] }), { config: ON, protectedPaths: PROT });
      expect(grant('src/__tests__/a.test.ts')).toMatch(/^follow-on-test:/);
      expect(grant('src/__tests__/b.test.ts')).toBeNull();
      expect(grant('src/__tests__/gone.test.ts')).toBeNull();
      expect(grant('plugin/scripts/orchestrator/hook-a.mjs')).toMatch(/^review-grant:/);
      expect(grant('plugin/scripts/orchestrator/hook-b.mjs')).toBeNull();
      // A branch that is not made yet has no link on it.
      expect(AA.grantReason(T({ branch: 'queue/NEW' }), 'plugin/scripts/orchestrator/hook-a.mjs', { config: ON, protectedPaths: PROT })).toMatch(/^review-grant:/);
    } finally {
      if (gitBefore === undefined) delete process.env.QUEUE_GIT;
      else process.env.QUEUE_GIT = gitBefore;
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('questionRefusal: only genuine choices become owner questions', () => {
  it('a track\'s technical question is refused while on, with the way to go on', () => {
    expect(AA.questionRefusal(ON, { track: 'A', category: 'technical' })).toMatch(/decide it, record it under Assumptions/);
  });

  it('genuine categories, the orchestrator\'s own questions and the setting off are never refused', () => {
    for (const category of ['product', 'architecture', 'security', 'legal', 'database', 'dependency', 'delete', 'ui', 'followups'])
      expect(AA.questionRefusal(ON, { track: 'A', category }), category).toBeNull();
    expect(AA.questionRefusal(ON, { track: null, category: 'technical' })).toBeNull();
    expect(AA.questionRefusal(OFF, { track: 'A', category: 'technical' })).toBeNull();
  });

  it('every refused category is a known ask-catalog category', () => {
    const keys = require('../../../../plugin/scripts/orchestrator/lib/askCatalog.js').KEYS;
    for (const k of AA.TRACK_DECIDES) expect(keys).toContain(k);
  });
});

describe('GRANT-ASK-LESS-1: each opened file starts reviewer-security with the file named', () => {
  const O = 'plugin/scripts/orchestrator';
  const protectedPaths = STANDARD.protectedPaths;
  it.each([`${O}/hook-push-guard.mjs`, `${O}/lib/approval/spend.js`, `${O}/lib/approvalAsk.js`, `${O}/lib/settings/keywords.json`, `${O}/review-packs/packs.json`, 'vitest.config.mjs'])('%s', async (p) => {
    const { reviewGrantReviewer } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
    const task = T({ mission: 'Fix the findings.', status: 'review' });
    const autoGrant = AA.grantFor(task, { config: ON, protectedPaths, readText: PLAIN });
    const plan = OFA.addFilesPlan(task, [p], { protectedPaths, autoGrant });
    expect(plan).toMatchObject({ add: [p], refused: [] });
    // Added during the track (the remark), and only changed on the branch: receive finds both.
    const added = { ...task, owned_files: [p], remarks: [OFA.grantedRemark(plan.granted)] };
    for (const [t, changed] of [[added, []], [task, [p]]] as [object, string[]][]) {
      const reviewers: { type: string; reasons?: string[] }[] = [];
      expect(reviewGrantReviewer(reviewers, () => GD.reviewGrants(t, changed, { protectedPaths, autoGrant }))).toContain(p);
      expect(reviewers).toMatchObject([{ type: 'reviewer-security', reasons: [expect.stringContaining(p)] }]);
    }
  });
});

// GRANT-AUTO-3: what the grant rules say about the files of deferred findings (cli/reviewItem.mjs restFileDecisions).
describe('the files of a review-rest task', () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
  const GUARD = 'plugin/scripts/orchestrator/hook-write-guard.mjs';
  const items = (...files: (string | null)[]) => files.map((file, i) => ({ key: `reviewer#1:L${i + 1}`, file, severity: 'L' }));
  const o = (extra: Record<string, unknown> = {}) => ({
    files: [GUARD, 'src/x.js', 'src/index.js', 'lib/index.js', 'package.json'],
    tasks: [T({ status: 'review', owned_files: [GUARD] })],
    config: ON,
    protectedPaths: PROT,
    readText: () => null,
    realPath: (p: string) => p,
    ...extra,
  });

  it('a name that is no single repo file, or no file at all, is not asked for', async () => {
    const R = await load();
    expect(R.restFilesAsked('A', items('nowhere.js', 'index.js', '-', null, '../out.js', 'src/x.js'), o())).toEqual([]);
    // Next to one, a file that still asks is named alone.
    expect(R.restFilesAsked('A', items('nowhere.js', 'package.json'), o())).toEqual([expect.objectContaining({ path: 'package.json', rule: 'hard' })]);
  });

  it('a review-grant is not asked for; it gives the remark receive reads, for the files the task got only', async () => {
    const R = await load();
    const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
    // The bare name is recorded with its full path.
    const list = items('hook-write-guard.mjs', 'src/x.js', 'package.json');
    expect(R.restFilesAsked('A', list, o()).map((x) => x.path)).toEqual(['package.json']);
    const g = R.restGrantRemark('A', list, [GUARD, 'src/x.js'], o(), '2026-12-22T00:00:00.000Z');
    expect(g?.files).toEqual([GUARD]);
    expect(g?.remark).toMatch(/^2026-12-22T00:00:00\.000Z files auto-granted \(with a deferred finding, by auto-grant\): /);
    expect(GD.reviewGrants({ remarks: [g?.remark] }, [])).toEqual([{ path: GUARD, reason: expect.stringMatching(/^review-grant:/) }]);
    expect(R.restGrantRemark('A', list, ['src/x.js'], o())).toBeNull();
    // Held by another active task: refused, so never recorded.
    const held = o({ tasks: [T({ id: 'B', status: 'running', owned_files: [GUARD] })] });
    expect(R.restGrantRemark('A', list, [GUARD], held)).toBeNull();
    expect(R.restFilesAsked('A', items(GUARD), held)).toEqual([expect.objectContaining({ rule: 'other-task' })]);
    // The rest task itself, started between the add and the edit, is no other owner of its own file.
    const started = o({ tasks: [T({ id: 'A-RV1', status: 'running', owned_files: [GUARD] })], self: 'A-RV1' });
    expect(R.restGrantRemark('A', list, [GUARD], started)?.files).toEqual([GUARD]);
  });
});

describe('queue.mjs question from a queue/ track branch (cli/owner.mjs cmdQuestion)', () => {
  const QUEUE_MJS = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const folders: string[] = [];
  afterEach(() => {
    for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });
  const setup = (config: object, task: object = {}) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-autoagreed-'));
    folders.push(folder);
    const repo = path.join(folder, 'repo');
    const wt = path.join(folder, 'wt');
    fs.mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: cleanEnvNoGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'user.name', 'test');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'start');
    git(repo, 'worktree', 'add', '-q', '-b', 'queue/TR-1', wt);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [{ id: 'TR-1', title: 't', class: 'K', domain: 'ci', status: 'running', owned_files: ['src/t.js'], mission: 'm', value: 5, content_min: 30, migr_tens: 0, depends_on: [], waiting_on: [], ...task }],
        resolved: [],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
        next_migr: 100,
      }),
    );
    const runIn = (cwd: string, ...args: string[]) =>
      spawnSync(process.execPath, [QUEUE_MJS, ...args], {
        cwd,
        env: cleanEnvNoGit({ QUEUE_ROOT: repo, QUEUE_FOLDER: folder, QUEUE_GIT: repo, QUEUE_CONFIG: configFile, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') }),
        encoding: 'utf8',
      });
    const run = (...args: string[]) => runIn(wt, ...args);
    const ask = (qid: string, category: string, extra: string[] = []) =>
      run('question', qid, '--text', 'Which name?', '--category', category, '--context', 'c', '--if-yes', 'y', '--if-no', 'n',
        '--recommendation', 'A', '--choice', 'A', '--choice', 'B', ...extra);
    const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    const questions = () => queue().question ?? {};
    const log = () => fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8');
    /** From the main checkout: a track worktree cannot close review items. */
    const defer = (key: string) => runIn(repo, 'review-item', 'TR-1', key, '--batch');
    const place = (...args: string[]) => runIn(repo, 'review-item', 'TR-1', ...args);
    /** Changes the first rest task in queue.json, as a start or an older version would have. */
    const setRest = (change: object) => {
      const q = queue();
      Object.assign(q.tasks[1], change);
      seedQueue(folder, { extra: q });
    };
    return { defer, place, setRest, rest:() => queue().tasks.slice(1), ask, addFiles: (files: string) => run('edit', 'TR-1', '--add-files', files), questions, task: () => queue().tasks[0], log };
  };

  it('GRANT-AUTO-3: a file question registers only the package file, one with granted files alone is not registered', () => {
    const p = setup({});
    const dir = 'plugin/scripts/orchestrator';
    const all = p.ask('TR-1.files', 'technical', ['--action', `1=TR-1:${dir}/hook-write-guard.mjs,${dir}/gates.mjs`]);
    expect(all.stderr).toBe('');
    expect(all.stdout).toMatch(/NOT ASKED: TR-1\.files is not registered/);
    expect(all.stdout).not.toMatch(/Question set/);
    expect(p.questions()['TR-1.files']).toBeUndefined();
    expect(p.task().owned_files).toEqual(['src/t.js', `${dir}/hook-write-guard.mjs`, `${dir}/gates.mjs`]);
    expect(p.log().match(/files-auto-granted/g)).toHaveLength(1);
    const some = p.ask('TR-1.more', 'technical', ['--action', `1=TR-1:${dir}/merge-track.mjs,${dir}/hook-push-guard.mjs,package.json`]);
    expect(some.stdout).toMatch(/Question set \(1\): TR-1\.more/);
    expect(p.questions()['TR-1.more'].actions).toEqual({ A: { task: 'TR-1', addFiles: ['package.json'] } });
    expect(p.task().owned_files).toEqual(expect.arrayContaining([`${dir}/merge-track.mjs`, `${dir}/hook-push-guard.mjs`]));
    // The checks of edit --add-files: a secret file and a path whose folder is not in the repo stay in the question.
    const before = p.task().owned_files;
    const kept = p.ask('TR-1.kept', 'technical', ['--action', '1=TR-1:.env,config/secrets.json,config/settings.json,lib/a.txt']);
    expect(kept.stdout).toMatch(/Question set \(1\): TR-1\.kept/);
    expect(kept.stdout).toMatch(/NOTE: lib\/a\.txt stays in the question: its folder is not in the repo; did you mean a\.txt\?/);
    expect(p.questions()['TR-1.kept'].actions).toEqual({ A: { task: 'TR-1', addFiles: ['.env', 'config/secrets.json', 'config/settings.json', 'lib/a.txt'] } });
    expect(p.task().owned_files).toEqual(before);
    // The other way to ask refuses the same files.
    for (const f of ['.env', 'config/secrets.json']) expect(p.addFiles(f).status, f).not.toBe(0);
    expect(p.addFiles('lib/a.txt').stderr).toMatch(/1 path\(s\) look misplaced[^\n]*\n {2}lib\/a\.txt: its folder is not in the repo; did you mean a\.txt\?/);
    expect(p.task().owned_files).toEqual(before);
  });

  it('GRANT-AUTO-3: a guard file on a new and on an extended rest task is recorded as a review-grant, and the task stays waiting', () => {
    const { reviewGrants } = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
    const [guard, gates] = ['hook-write-guard.mjs', 'gates.mjs'].map((f) => `plugin/scripts/orchestrator/${f}`);
    const low = (code: string, file: string) => ({ key: `reviewer#1:${code}`, code, reviewer: 'reviewer', round: 1, severity: 'L', mark: 'defer', class: 'other', file, line: 1, text: 'a low', status: 'open', disposition: null });
    const p = setup({}, { status: 'review', review_items: [low('L1', guard), low('L2', gates), low('L3', guard)] });
    const made = p.defer('reviewer#1:L1');
    expect(made.status, made.stdout + made.stderr).toBe(0);
    expect(made.stdout).toContain(`AUTO-GRANT: TR-1-RV1 got ${guard} as a review-grant`);
    expect(p.rest()).toMatchObject([{ id: 'TR-1-RV1', status: 'waiting', owned_files: [guard] }]);
    expect(reviewGrants(p.rest()[0], []).map((g: { path: string }) => g.path)).toEqual([guard]);
    const more = p.defer('reviewer#1:L2');
    expect(more.status, more.stdout + more.stderr).toBe(0);
    expect(p.rest()).toMatchObject([{ id: 'TR-1-RV1', status: 'waiting', owned_files: [guard, gates] }]);
    expect(reviewGrants(p.rest()[0], []).map((g: { path: string }) => g.path)).toEqual([guard, gates]);
    // One more finding on a recorded file writes no second record.
    expect(p.defer('reviewer#1:L3').status).toBe(0);
    expect(p.rest()[0].remarks.filter((r: string) => r.includes('files auto-granted'))).toHaveLength(2);
    // ALIAS-READ-1: packed into a batch, the grants are still named to reviewer-security at receive.
    const { batchPack } = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js');
    const { reviewGrantBrief } = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
    const other = { ...p.rest()[0], id: 'O-1', labels: [], owned_files: ['src/o.js'], remarks: [] };
    const queue = { tasks: [...p.rest(), other], resolved: [] };
    const packed = batchPack(queue, ['TR-1-RV1', 'O-1'], { newId: 'PACK-1', mission: 'm' });
    expect(packed.error).toEqual([]);
    expect(packed.new.remarks).toBeUndefined();
    expect(reviewGrantBrief(reviewGrants(packed.new, [], { tasks: queue.tasks }))).toContain(`${guard}, ${gates}`);
  });

  it('REVIEW-GATE-GRANT-1: review-item records the review-grant of a rest task that has started: it is no other owner of its own file', () => {
    const { reviewGrants } = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
    const guard = 'plugin/scripts/orchestrator/hook-write-guard.mjs';
    const low = (code: string) => ({ key: `reviewer#1:${code}`, code, reviewer: 'reviewer', round: 1, severity: 'L', mark: 'defer', class: 'other', file: guard, line: 1, text: 'a low', status: 'open', disposition: null });
    const p = setup({}, { status: 'review', review_items: [low('L1'), low('L2')] });
    expect(p.defer('reviewer#1:L1').status).toBe(0);
    // Started, and its grant was never recorded (an earlier step stopped halfway).
    p.setRest({ status: 'running', remarks: [] });
    const r = p.place('reviewer#1:L2', '--task', 'TR-1-RV1', '--note', 'it fits there');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`AUTO-GRANT: TR-1-RV1 got ${guard} as a review-grant`);
    expect(reviewGrants(p.rest()[0], []).map((g: { path: string }) => g.path)).toEqual([guard]);
  });

  it('ALIAS-READ-1: --task and --map into a waiting rest task refuse what --batch refuses, and change nothing', () => {
    const item = (code: string, file: string) => ({ key: `reviewer#1:${code}`, code, reviewer: 'reviewer', round: 1, severity: code[0], mark: 'defer', class: 'other', file, line: 1, text: 'a finding', status: 'open', disposition: null });
    const p = setup({}, { status: 'review', review_items: [item('L1', 'src/t.js'), item('M1', 'src/t.js'), item('L2', '.github/workflows/ci.yml'), item('L3', 'src/t.js')] });
    expect(p.defer('reviewer#1:L1').status).toBe(0);
    expect(p.rest()).toMatchObject([{ id: 'TR-1-RV1', status: 'waiting' }]);
    const before = p.rest();
    const place = (...args: string[]) => p.place(...args, '--note', 'it fits there');
    expect(place('reviewer#1:M1', '--task', 'TR-1-RV1').stderr).toMatch(/Not closed: TR-1-RV1 is a waiting review-rest task, and the owner has not approved it/);
    expect(place('--map', 'reviewer#1:L3=TR-1-RV1,reviewer#1:M1=TR-1-RV1').stderr).toMatch(/Nothing changed: .*\n.*reviewer#1:M1: TR-1-RV1 is a waiting review-rest task/);
    expect(place('reviewer#1:L2', '--task', 'TR-1-RV1').stderr).toMatch(/ci\.yml needs the owner's yes/);
    expect(p.rest()).toEqual(before);
    const ok = place('reviewer#1:L3', '--task', 'TR-1-RV1');
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
  });

  it('on (default): a technical question is refused, a product question is registered', () => {
    const p = setup({});
    const t = p.ask('TR-1.name', 'technical');
    expect(t.status).not.toBe(0);
    expect(t.stderr).toMatch(/Not registered: TR-1\.name: .*record it under Assumptions/);
    expect(p.questions()['TR-1.name']).toBeUndefined();
    const q = p.ask('TR-1.scope', 'product');
    expect(q.stderr).toBe('');
    expect(p.questions()['TR-1.scope']).toBeTruthy();
  });

  it('off: the technical question is registered as before', () => {
    const p = setup({ merge: { autoAgreed: false } });
    const t = p.ask('TR-1.name', 'technical');
    expect(t.stderr).toBe('');
    expect(p.questions()['TR-1.name']).toBeTruthy();
  });
});
