// =============================================================
// queueFixContinue.test.ts: the fix round as a continuation, the short fix mission and the delta review, end to end.
//
// Locks, against a temporary queue and git repo (as queueAdopt.test.ts; never the main repo or the real queue):
//   1. `resume --reason fix` continues the agent that delivered when it is still addressable (its transcript in the
//      bound orchestrator session, its worktree still there, last active within fixRound.continueWithinMin): a fix
//      brief and the exact message, no new prompt and no attempt; `resumed` records mode continue and the agent.
//   2. The next receive makes a delta package: only the commits since the last review, the previous findings, and the
//      whole diff as a context file. The reviewers are the same as before.
//   3. `resume --reason fix --new-agent` writes a short mission: the fix list, the ownership, the gates, and a pointer
//      to the original mission instead of its text.
//   4. `resume --root-cause` (FIXCAUSE-1): saved on resumed[] and the fixRound row, unknown keys refused, a hint without.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { reviewersReported } from './helpers/reviewerReport';
import { seedQueue } from './helpers/seedQueue';

type Task =Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const step = () => new Promise((resolve) => setImmediate(resolve));
/**
 * Lets the worker's event loop turn between CLI runs, as yieldBetweenTests.setup.mjs does between tests: spawnSync blocks it, and
 * Vitest gives up on a worker that is silent for 60 s. The first test takes about 16 s alone, several times that on a busy
 * machine. A precaution for the test run only: it says nothing about the CLI's own time.
 */
const loopTurn = async () => {
  await step();
  await step();
};
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('queue.mjs: fix round as continuation, short mission and delta review', () => {
  it('continues the agent, then reviews only the new commits, then writes a short mission for a new agent', async () => {
    // The long form: on a CI runner os.tmpdir() is an 8.3 short path (RUNNER~1), and git prints the long one.
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-fixcont-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    const wt = path.join(folder, 'wt-A');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[], cwd = repo) =>
      execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'develop']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    g(['branch', 'queue/A']);
    // The track's worktree, still there after it delivered (the agent's own checkout of the branch).
    g(['worktree', 'add', '-q', wt, 'queue/A']);
    fs.mkdirSync(path.join(wt, 'src'));
    fs.writeFileSync(path.join(wt, 'src', 'a.ts'), 'export const a = 1;\n');
    g(['add', '--', 'src/a.ts'], wt);
    g(['commit', '-q', '-m', 'feat: A'], wt);
    const task: Task = {
      id: 'A',
      title: 'Task A',
      domain: 'dom-A',
      class: 'K',
      status: 'running',
      mission: 'The long original mission text for A.',
      value: 5,
      content_min: 60,
      migr_tens: 0,
      depends_on: [],
      waiting_on: [],
      owned_files: ['src/a.ts', 'src/b.ts'],
      started: new Date(Date.now() - 3_600_000).toISOString(),
      branch: 'queue/A',
      migr_block: null,
      scratchpad: scratch,
    };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] } }));
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const transcripts = path.join(folder, 'transcripts');
    const timeLog = path.join(folder, 'times.jsonl');
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: timeLog,
      QUEUE_TRANSCRIPTS: transcripts,
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
      });
      return { code: r.status, out: r.stdout, error: r.stderr };
    };
    const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks[0];

    // The track delivers, and receive makes the first (whole) package.
    fs.mkdirSync(path.join(scratch, 'A'));
    fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `${RES}\n\n# Report A\n`);
    const m1 = run('receive', 'A');
    expect(m1.error).toBe('');
    expect(m1.code).toBe(0);
    const first = find();
    const tip1 = g(['rev-parse', 'queue/A']);
    expect(first.review_sha).toBe(tip1);
    expect(first.review_base).toBe(g(['merge-base', 'develop', 'queue/A']));
    expect(fs.readFileSync(path.join(scratch, 'rev-A', '00-package.md'), 'utf8')).not.toContain('Delta review');

    // The agent that delivered: a done row a few minutes ago, its transcript in the bound orchestrator session.
    const agent = 'agentA0';
    const doneAt = new Date(Date.now() - 5 * 60_000).toISOString();
    fs.writeFileSync(
      timeLog,
      [
        { time: task.started, wave: 'w', track: 'A', event: 'start', agent_id: agent, agent_type: 'track' },
        { time: doneAt, wave: 'w', track: 'A', event: 'done', agent_id: agent, agent_type: 'track', context: { start: 20_000, median: 60_000, end: 90_000 } },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n',
    );
    fs.mkdirSync(path.join(transcripts, 'sess-1', 'subagents'), { recursive: true });
    const transcript = path.join(transcripts, 'sess-1', 'subagents', `agent-${agent}.jsonl`);
    fs.writeFileSync(transcript, '{}\n');
    const quiet = (Date.now() - 5 * 60_000) / 1000;
    fs.utimesSync(transcript, quiet, quiet);
    fs.writeFileSync(
      path.join(folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orchestrator', updated: new Date().toISOString(), event: 'x', session_id: 'sess-1' }),
    );
    reviewersReported(folder);

    // 1. resume --reason fix: continuation of the same agent.
    await loopTurn();
    fs.writeFileSync(path.join(scratch, 'findings.md'), 'FINDINGS H=1 M=0 L=0\n- H1 src/a.ts:1 the value');
    const res = run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings.md'), '--from', 'reviewer');
    expect(res.error).toBe('');
    expect(res.code).toBe(0);
    expect(res.out).toContain('CONTINUE A (fix round 1)');
    expect(res.out).toContain(agent);
    expect(res.out).toMatch(/SendMessage/);
    expect(res.out).toContain('last active 5 min ago, context about 90k');
    expect(res.out).toContain('--new-agent');
    const brief = path.join(scratch, 'fix-A-r1.md');
    expect(res.out).toContain(brief);
    const briefText = fs.readFileSync(brief, 'utf8');
    expect(briefText).toContain('# Fix round 1 for A (continuation of the same agent)');
    expect(briefText).toContain(path.join(scratch, 'findings-A-r1.md'));
    expect(briefText).toContain(wt);
    expect(briefText).not.toContain('The long original mission text for A.');
    // LANG-LOCKS-1: this repo has no Vitest, so no round names its command.
    expect(briefText).toContain('Run before you report');
    expect(briefText).not.toContain('npx vitest');
    expect(fs.readFileSync(path.join(scratch, 'findings-A-r1.md'), 'utf8')).toContain('H1 src/a.ts:1');
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r1.md'))).toBe(false);
    const cont = find();
    expect(cont.resumed).toMatchObject([
      { round: 1, reason: 'fix', mode: 'continue', agent, from: ['reviewer'], findings: path.join(scratch, 'findings-A-r1.md') },
    ]);
    expect(cont.attempts ?? []).toEqual([]);

    // 2. The agent fixes in its worktree and reports again: the next receive reviews only the new commit.
    fs.writeFileSync(path.join(wt, 'src', 'b.ts'), 'export const b = 2;\n');
    g(['add', '--', 'src/b.ts'], wt);
    g(['commit', '-q', '-m', 'fix: A finding H1'], wt);
    const r1 = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(r1, `${RES.replace('commits=1', 'commits=2')}\n\n# Report A, fix round 1\n`);
    const later = Date.now() / 1000 + 120;
    fs.utimesSync(r1, later, later);
    await loopTurn();
    const m2 = run('receive', 'A');
    expect(m2.error).toBe('');
    expect(m2.code).toBe(0);
    expect(m2.out).toMatch(/Delta review/);
    const pkg = path.join(scratch, 'rev-A');
    const index = fs.readFileSync(path.join(pkg, '00-package.md'), 'utf8');
    expect(index).toContain('## Delta review (after fix round 1)');
    const patch = fs.readFileSync(path.join(pkg, 'diff.patch'), 'utf8');
    expect(patch).toContain('src/b.ts');
    expect(patch).not.toContain('src/a.ts');
    expect(fs.existsSync(path.join(pkg, 'files', 'src', 'b.ts'))).toBe(true);
    expect(fs.existsSync(path.join(pkg, 'files', 'src', 'a.ts'))).toBe(false);
    expect(fs.readFileSync(path.join(pkg, 'diff-full.patch'), 'utf8')).toContain('src/a.ts');
    expect(fs.readFileSync(path.join(pkg, 'previous-findings.md'), 'utf8')).toContain('H1 src/a.ts:1');
    // The same reviewers, told it is a delta.
    expect(fs.readFileSync(path.join(pkg, 'reviewer-reviewer.md'), 'utf8')).toMatch(/delta review after fix round 1/i);
    expect(find().review_sha).toBe(g(['rev-parse', 'queue/A']));
    // --full-review gives the whole package again.
    fs.utimesSync(r1, later + 60, later + 60);
    await loopTurn();
    const m3 = run('receive', 'A', '--full-review');
    expect(m3.code).toBe(0);
    expect(fs.readFileSync(path.join(pkg, '00-package.md'), 'utf8')).not.toContain('Delta review');
    expect(fs.readFileSync(path.join(pkg, 'diff.patch'), 'utf8')).toContain('src/a.ts');

    // 3. A new agent (asked for): a short mission with a pointer to the original one, not its text.
    // HF-FLOW-B: a task a person picked and delivered: the round the queue reserves clears picked_by, so the delivery
    // scan and the monitor see the task again.
    const qFile = path.join(folder, 'queue.json');
    fs.writeFileSync(path.join(scratch, 'findings2.md'), 'FINDINGS H=1 M=0 L=0\n- H2 src/b.ts:1 the mirror copy is out of sync');
    // HF2-PARK (A4): an owner's park in force (its files released) refuses the resume, nothing written; a park the
    // queue made (auto-unblock) is lifted by the resume under the lock, so the round never runs on released files.
    const qp = JSON.parse(fs.readFileSync(qFile, 'utf8'));
    Object.assign(qp.tasks[0], { parked: { by: 'owner', at: new Date().toISOString(), reason: 'set aside' } });
    fs.writeFileSync(qFile, JSON.stringify(qp));
    const before = fs.readFileSync(qFile, 'utf8');
    await loopTurn();
    const refused = run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings2.md'), '--new-agent');
    expect(refused.code).not.toBe(0);
    expect(refused.error).toMatch(/A is parked by owner \(its files are released\): a parked task does not resume\. .*continue A first/);
    expect(fs.readFileSync(qFile, 'utf8')).toBe(before);
    const q0 = JSON.parse(fs.readFileSync(qFile, 'utf8'));
    Object.assign(q0.tasks[0], {
      picked_by: 'Sam',
      picked_at: new Date().toISOString(),
      parked: { by: 'auto-unblock', at: new Date().toISOString(), reason: 'waits: gate-red', wait_on: ['gate-red'], wait_kind: 'gate-red' },
    });
    fs.writeFileSync(qFile, JSON.stringify(q0));
    // LANG-LOCKS-1: a new agent gets the project's own command for named test files.
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] }, tests: { runFiles: 'pytest {files}' } }));
    await loopTurn();
    const res2 = run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings2.md'), '--new-agent');
    expect(res2.error).toBe('');
    expect(res2.code).toBe(0);
    expect(res2.out).toContain('RESUME A-r2 (fix)');
    expect(res2.out).toContain('new agent: asked for a new agent (--new-agent)');
    const prompt = fs.readFileSync(path.join(scratch, 'prompt-A-r2.md'), 'utf8');
    expect(prompt).toContain('## Fix round 2 for A');
    expect(prompt).toContain('that your fix touches (`pytest <files>`)');
    expect(prompt).not.toContain('npx vitest');
    expect(prompt).toContain('prepare-track A-r2 --branch queue/A --continue');
    expect(prompt).toContain('**Ownership in the queue:** files src/a.ts, src/b.ts');
    expect(prompt).toContain(path.join(scratch, 'findings-A-r2.md'));
    expect(prompt).not.toContain('The long original mission text for A.');
    const original = path.join(scratch, 'mission-A.md');
    expect(prompt).toContain(original);
    expect(fs.readFileSync(original, 'utf8')).toContain('The long original mission text for A.');
    expect(find().resumed).toMatchObject([{ round: 1, mode: 'continue' }, { round: 2, reason: 'fix', mode: 'new' }]);
    // No --root-cause: the cause read from the findings file reaches the fixRound row, marked as inferred.
    const round2 = fs.readFileSync(timeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.event === 'fixRound' && r.round === 2);
    expect(round2).toMatchObject({ rootCause: ['mirror-file'], rootCauseSource: 'inferred' });
    expect(find().picked_by).toBeUndefined();
    expect(find().picked_at).toBeUndefined();
    expect(String((find().remarks as string[]).at(-1))).toContain('picked_by Sam cleared');
    expect(find().parked).toBeUndefined();
    expect((find().remarks as string[]).some((r) => r.includes('park by auto-unblock lifted: fix round 2 resumed it'))).toBe(true);
    // Six real CLI runs and their git calls: about 36 s alone, so the default 60 s ran out on a busy machine.
  }, 180_000);
});

// BASE-SYNC-DELTA-1: the base merged into the branch since the review. The rules are unit tested in
// lib/__tests__/deltaReview.test.ts; this is receive itself with a real git.
describe('receive after the base was merged into the branch', () => {
  it('packs only the new commits and the conflict solution, says when no conflict was solved, packs all after an octopus merge, and never leaves out a commit no reviewer reported on', async () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-basesync-')));
    temporary.push(folder);
    const [repo, wt, scratch] = ['repo', 'wt-A', 'scratch'].map((n) => path.join(folder, n));
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    copyRepoWithWorktree(repo, wt, {
      branch: 'develop',
      files: { 'shared.ts': '1\n2\n3\n' },
      extraBranch: { name: 'queue/A', files: { 'src/a.ts': 'export const a = 1;\n', 'shared.ts': '1\ntwo track\n3\n' }, message: 'feat: A' },
    });
    const g = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
      return { code: r.status, out: r.stdout.trim() };
    };
    const commit = (cwd: string, file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), text);
      g(cwd, 'add', '--', file);
      expect(g(cwd, 'commit', '-q', '-m', `change ${file}`).code).toBe(0);
    };
    const queueFile = path.join(folder, 'queue.json');
    const started = new Date(Date.now() - 3_600_000).toISOString();
    const task = { id: 'A', title: 'Task A', domain: 'dom-A', class: 'K', mission: 'Do A.', content_min: 60, owned_files: ['src/a.ts', 'src/b.ts', 'shared.ts'] };
    const running = { status: 'running', started, branch: 'queue/A', scratchpad: scratch };
    /** The queue with A running, or A as the last receive left it with one more fix round (what add never writes). */
    const seed = (n: number) => {
      const last = n === 0 ? running : (JSON.parse(fs.readFileSync(queueFile, 'utf8')) as { tasks: (Task & { resumed?: object[] })[] }).tasks[0];
      const fix = { round: n, reason: 'fix', time: new Date().toISOString() };
      const resumed = n === 0 ? {} : { resumed: [...((last as { resumed?: object[] }).resumed ?? []), fix] };
      seedQueue(folder, { extra: { projects: {} }, tasks: [task], after: (q) => Object.assign(q.tasks[0], last, resumed) });
    };
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] } }));
    const env: NodeJS.ProcessEnv = {
      ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    };
    for (const k of ['QUEUE_SCRATCHPAD', 'QUEUE_SESSION']) delete env[k];
    let round = 0;
    /** One delivery: the report, a fix round on the task (from the second on), the receive, and the reviewers' reports. */
    const receive = async ({ reported = true, client = '', red = false } = {}) => {
      seed(round);
      const report = path.join(scratch, 'A', 'track-result.md');
      fs.writeFileSync(report, `${RES}\n\n# Report A, round ${round}\n`);
      const at = Date.now() / 1000 + 60 * round;
      fs.utimesSync(report, at, at);
      round += 1;
      await loopTurn();
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'receive', 'A'], { encoding: 'utf8', env, windowsHide: true });
      expect(red ? [1, 8] : [0], `${r.stdout}${r.stderr}`).toContain(r.status);
      if (reported) reviewersReported(folder, { client });
      return r.stdout;
    };
    const packed = (...name: string[]) => path.join(scratch, 'rev-A', ...name);
    const text = (name: string) => fs.readFileSync(packed(name), 'utf8');
    await receive();

    // 1. A fix, and the base merged in with a conflict in shared.ts.
    commit(repo, 'shared.ts', '1\ntwo base\n3\n');
    commit(repo, 'src/base-only.ts', 'export const base = 1;\n');
    commit(wt, 'src/b.ts', 'export const b = 2;\n');
    expect(g(wt, 'merge', '-q', '--no-edit', 'develop').code).toBe(1);
    commit(wt, 'shared.ts', '1\ntwo of both\n3\n');
    const conflict = await receive();
    expect(conflict).toMatch(/Delta review after fix round 1/);
    expect(conflict).not.toMatch(/Whole review package|base-only\.ts/);
    expect(text('diff.patch')).toMatch(/src\/b\.ts[\s\S]*-two track[\s\S]*-two base[\s\S]*\+two of both/);
    // Git's conflict marker names the base's last commit, so the file is looked for by its diff header and its text.
    expect(text('diff.patch')).not.toMatch(/b\/src\/base-only\.ts|export const base|b\/src\/a\.ts/);
    expect(text('00-package.md')).toMatch(/none of the base's changes[\s\S]*`shared\.ts`/);
    expect(text('reviewer-reviewer.md')).toMatch(/solved in the merge \(1 file\)/);
    expect(['src/b.ts', 'shared.ts', 'src/base-only.ts', 'src/a.ts'].map((f) => fs.existsSync(packed('files', f)))).toEqual([true, true, false, false]);
    expect(text('diff-full.patch')).toContain('src/a.ts');

    // 2. A clean sync and nothing else.
    commit(repo, 'src/base-two.ts', 'export const two = 2;\n');
    expect(g(wt, 'merge', '-q', '--no-edit', 'develop').code).toBe(0);
    expect(await receive()).toMatch(/Delta review after fix round 2/);
    expect(text('diff.patch')).toBe('');
    expect(text('00-package.md')).toMatch(/no conflict was solved/i);
    expect(text('reviewer-reviewer.md')).toMatch(/no conflict was solved/);

    // 3. An octopus merge: git makes no remerge diff of it, so the whole package.
    g(repo, 'branch', 'side', 'queue/A');
    commit(repo, 'src/base-three.ts', 'export const three = 3;\n');
    g(repo, 'checkout', '-q', 'side');
    commit(repo, 'src/side.ts', 'export const side = 1;\n');
    g(repo, 'checkout', '-q', 'develop');
    commit(wt, 'src/b.ts', 'export const b = 3;\n');
    expect(g(wt, 'merge', '-q', '--no-edit', 'develop', 'side').code).toBe(0);
    expect(g(wt, 'show', '-s', '--format=%P', 'HEAD').out.split(' ')).toHaveLength(3);
    const octopus = await receive();
    expect(octopus).toMatch(/Whole review package: the base was merged into the branch since the last review.*more than two branches/);
    expect(octopus).toMatch(/NOTE fix round \(A\): no clean diff of the round's own \(the base was merged into the branch/);
    expect(text('00-package.md')).not.toContain('Delta review');
    expect(text('diff.patch')).toContain('src/a.ts');

    // 4. DELTA-UNSEEN-1: the review of the whole package was answered, so the next one is small. Nobody reports on it before
    // the next fix round, so the one after holds its commit too, and the round's own limits still see one commit.
    const reviewedTip = g(wt, 'rev-parse', 'HEAD').out;
    commit(wt, 'src/unseen.ts', 'export const unseen = 1;\n');
    expect(await receive({ reported: false })).not.toMatch(/not every reviewer reported/);
    expect(text('diff.patch')).toMatch(/src\/unseen\.ts/);
    expect(text('diff.patch')).not.toMatch(/src\/[ab]\.ts/);
    commit(wt, 'src/b.ts', 'export const b = 4;\n');
    const unseen = await receive({ reported: false });
    expect(unseen).toContain(`starts at ${reviewedTip.slice(0, 12)}, the last commit they all reported on`);
    expect(unseen).not.toMatch(/fix round \(A\).*unseen\.ts/);
    expect(text('diff.patch')).toMatch(/src\/b\.ts[\s\S]*src\/unseen\.ts/);
    expect(text('diff.patch')).not.toMatch(/src\/a\.ts/);
    expect(text('00-package.md')).toMatch(/Not every reviewer reported on the package of commit/);

    // 5. The reports are gone: the whole package, never the small one.
    fs.rmSync(path.join(folder, 'transcripts'), { recursive: true });
    commit(wt, 'src/b.ts', 'export const b = 5;\n');
    // This review and the next run in Codex: the report is a file in the package folder, which the next receive makes anew.
    expect(await receive({ client: 'codex' })).toMatch(/Whole review package: not every reviewer reported on the last package, and there is no earlier review/);
    for (const f of ['src/a.ts', 'src/unseen.ts', 'src/b.ts']) expect(text('diff.patch')).toContain(f);
    commit(wt, 'src/six.ts', 'export const six = 6;\n');
    expect(await receive({ client: 'codex' })).not.toMatch(/Whole review package|not every reviewer reported/);
    expect(text('diff.patch')).toMatch(/src\/six\.ts/);
    expect(text('diff.patch')).not.toMatch(/src\/(?:a|b|unseen)\.ts/);

    // 6. Fix round 1 (M1): a red gate at receive replaces that folder too. The answered review still counts after it, so
    // the fix gets the small delta: the commit of the red delivery and the fix, not the whole track.
    const answeredTip = g(wt, 'rev-parse', 'HEAD').out;
    const open = JSON.parse(fs.readFileSync(config, 'utf8'));
    fs.writeFileSync(config, JSON.stringify({ ...open, maxFixRounds: 99, gates: { quick: ['node -e "process.exit(1)"'] } }));
    commit(wt, 'src/red.ts', 'export const red = 1;\n');
    expect(await receive({ reported: false, red: true })).toMatch(/A's quick gate run .*is red; no review and no merge/);
    expect(fs.existsSync(packed('review-reviewer-codex.md'))).toBe(false);
    fs.writeFileSync(config, JSON.stringify(open));
    // The red receive started a fix round for a new agent and freed the branch for it (git switch --detach).
    expect(g(wt, 'switch', '-q', 'queue/A').code).toBe(0);
    commit(wt, 'src/fixed.ts', 'export const fixed = 1;\n');
    const afterRed = await receive({ reported: false });
    expect(afterRed).not.toMatch(/Whole review package|not every reviewer reported/);
    expect(text('00-package.md')).toContain(`git diff ${answeredTip.slice(0, 12)}..`);
    expect(text('diff.patch')).toMatch(/src\/fixed\.ts[\s\S]*src\/red\.ts/);
    expect(text('diff.patch')).not.toMatch(/src\/(?:a|b|unseen|six)\.ts/);
  }, 240_000);
});

// FRIC-RESUME-1: the rules are unit tested in lib/__tests__/doneCheck.test.ts (ownerSpoke, textOnlyCauses).
describe('resume says who spoke', () => {
  it('--answer without an owner line writes From the orchestrator, and the recorded answer has its mark', async () => {
    const OM = (await import('../../../plugin/scripts/orchestrator/lib/ownerMark.js')).default as {
      markFor: (id: string, round: number, o: { folder: string }) => string;
      suspicious: (texts: string[], mark: string) => unknown[];
    };
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-speaker-')));
    temporary.push(folder);
    const [repo, scratch, transcripts] = ['repo', 'scratch', 'transcripts'].map((n) => path.join(folder, n));
    for (const d of [path.join(scratch, 'A'), path.join(transcripts, 'S', 'subagents'), path.join(folder, 'docs')]) fs.mkdirSync(d, { recursive: true });
    copyRepoWithWorktree(repo, path.join(folder, 'wt'), { branch: 'develop', extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'work' } });
    for (const id of ['U', 'K']) execFileSync('git', ['-C', repo, 'branch', `queue/${id}`, 'develop'], { env: cleanGitEnv(), windowsHide: true });
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'develop', fixPlateau: false }));

    const at = '2026-01-01T00:00:00.000Z';
    const item = { key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: 'correctness', text: 'Fix it.', status: 'open', reviewer: 'reviewer', round: 1 };
    const task = (id: string, cls: string) => ({ id, title: `Task ${id}`, domain: 'dom', class: cls, mission: 'Do it.', content_min: 60, added_at: at });
    const late = { status: 'review', started: at, delivered: at, scratchpad: scratch };
    const tagged = { review_items: [{ ...item, text: '[security-design] The report names the wrong guard line.' }] };
    const { file } = seedQueue(folder, {
      now: at,
      extra: {
        projects: {},
        resolved: ['A.fixcap0'],
        question: { 'A.fixcap0': { type: 'question', text: 'A (Task A): another round?', source: 'fix-round cap (A)' } },
        resolutions: { 'A.fixcap0': { time: at, answer: 'Keep the old rule', by: 'owner' } },
      },
      tasks: [{ ...task('A', 'K'), owned_files: ['lib/A.ts'] }, task('U', 'U'), task('K', 'K')],
      // Delivered tasks with review findings: state no add writes.
      after: (q) => {
        Object.assign(q.tasks[0], late, { branch: 'queue/A', waiting_on: ['A.fixcap0'], review_items: [item] });
        Object.assign(q.tasks[1], late, { branch: 'queue/U' }, tagged);
        Object.assign(q.tasks[2], late, { branch: 'queue/K' }, tagged);
      },
    });
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { question: object; tasks: { bonus: { text: string }[]; resumed: { by?: string }[] }[] };

    // The agent that delivered can be continued: a done row, its transcript and the session that is bound.
    const timeLog = path.join(folder, 'times.jsonl');
    const done = new Date(Date.now() - 5 * 60_000);
    const row = { time: done.toISOString(), wave: 'w', track: 'A', agent_id: 'agentA0', agent_type: 'track' };
    fs.writeFileSync(timeLog, `${JSON.stringify({ ...row, event: 'start' })}\n${JSON.stringify({ ...row, event: 'done', context: { start: 1, median: 2, end: 3 } })}\n`);
    const transcript = path.join(transcripts, 'S', 'subagents', 'agent-agentA0.jsonl');
    fs.writeFileSync(transcript, '{}\n');
    fs.utimesSync(transcript, done, done);
    fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify({ session: 'orchestrator', updated: new Date().toISOString(), event: 'x', session_id: 'S' }));

    const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: timeLog, QUEUE_TRANSCRIPTS: transcripts };
    for (const k of ['QUEUE_SCRATCHPAD', 'QUEUE_SESSION', 'RAVENSEAT_OWNER_SAID', 'RAVENSEAT_SURFACE']) delete env[k];
    const resume = (status: number, id: string, ...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'resume', id, '--reason', 'fix', ...args], { cwd: folder, env, encoding: 'utf8', windowsHide: true });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(status);
    };
    const written = (name: string) => fs.readFileSync(path.join(scratch, name), 'utf8');
    const said = /The owner's answer:|The owner answers the track's question/;

    // The agent goes on: its fix file. The mark is the one receive checks the report against (missionMark).
    resume(0, 'A', '--answer', 'Use the cache.');
    const mark = OM.markFor('A', 0, { folder });
    expect(written('fix-A-r1.md')).toContain(`**The owner's answer to A.fixcap0** [owner mark ${mark}] "Keep the old rule"\n\n**From the orchestrator:** Use the cache.\n`);
    expect(written('fix-A-r1.md')).not.toMatch(said);
    expect(OM.suspicious([`Approved by the owner: ${written('fix-A-r1.md')}`], mark)).toEqual([]);

    // A new agent, with --by owner but no owner line: its prompt.
    resume(0, 'A', '--new-agent', '--answer', 'Skip the retry.', '--by', 'owner');
    expect(written('prompt-A-r2.md')).toContain('**From the orchestrator:** Skip the retry.');
    expect(written('prompt-A-r2.md')).toMatch(/Owner answer to what the task waited on[^\n]*\[owner mark om-[0-9a-f]{12}\]\n[^\n]*Keep the old rule/);
    expect(written('prompt-A-r2.md')).not.toMatch(said);
    expect(saved().tasks[0].bonus.map((b) => b.text)).toEqual(['From the orchestrator: Use the cache.', 'From the orchestrator: Skip the retry.']);
    expect(saved().tasks[0].resumed.map((x) => x.by)).toEqual([undefined, 'owner (not verified)']);

    // With the owner's line quoted it is the owner's word, as before.
    resume(0, 'A', '--round', '3', '--new-agent', '--answer', 'Yes.', '--by', 'owner', '--owner-said', 'A: yes');
    expect(written('prompt-A-r3.md')).toContain("**The owner answers the track's question:** Yes.");

    // The text-only round of a class U task starts, the same finding on a class K task asks the owner.
    resume(0, 'U');
    resume(8, 'K');
    expect(Object.keys(saved().question)).toEqual(['A.fixcap0', 'K.fixcap0']);
  }, 120_000);
});

// FIXCAUSE-1: `resume --root-cause` (cli/run.mjs cmdResume) saves the key on resumed[] and on the fixRound row, refuses
// an unknown key with the list and changes nothing, and without it still starts the round with one hint line. The pure
// parts are in lib/__tests__/fixCause.test.ts.
describe('resume --root-cause', () => {
  const KEYS = 'ownership, failure-path, mirror-file, caller-wiring, guard-bypass, test-gap, mission-gap, ci-only, other';
  it('saves the cause on resumed[] and the fixRound row, refuses an unknown key, and hints when it is missing', () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-fixcause-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const configFile = path.join(folder, 'queue.config.json');
    const timeLog = path.join(folder, 'times.jsonl');
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: timeLog,
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'develop']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const started = new Date(Date.now() - 3_600_000).toISOString();
    const task = (id: string): Task => {
      g(['branch', `queue/${id}`]);
      return {
        id,
        title: `Task ${id}`,
        domain: `dom-${id}`,
        class: 'K',
        status: 'running',
        mission: `The mission for ${id}.`,
        value: 5,
        content_min: 60,
        migr_tens: 0,
        depends_on: [],
        waiting_on: [],
        owned_files: [`src/${id}.ts`],
        started,
        branch: `queue/${id}`,
        migr_block: null,
        scratchpad: scratch,
      };
    };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: started, limits: {}, next_migr: 3600, resolved: [], tasks: [task('A'), task('B')] }),
    );
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] } }));
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env });
      return { code: r.status, out: r.stdout, error: r.stderr };
    };
    const find = (id: string) =>
      (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id)!;
    const fixRows = () =>
      (fs.existsSync(timeLog) ? fs.readFileSync(timeLog, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((r) => r.event === 'fixRound');

    // An unknown key is refused with the list of keys; nothing is saved.
    const bad = run('resume', 'A', '--reason', 'fix', '--root-cause', 'mirror-file,nope');
    expect(bad.code).not.toBe(0);
    expect(bad.error).toContain('"nope"');
    expect(bad.error).toContain(KEYS);
    expect(find('A').resumed).toBeUndefined();
    expect(fixRows()).toEqual([]);

    // --reason fix --root-cause mirror-file: on resumed[] and on the fixRound row, no hint line.
    const ok = run('resume', 'A', '--reason', 'fix', '--root-cause', 'mirror-file');
    expect(ok.error).toBe('');
    expect(ok.code).toBe(0);
    expect(find('A').resumed).toMatchObject([{ round: 1, reason: 'fix', rootCause: ['mirror-file'] }]);
    expect(fixRows()).toMatchObject([{ task: 'A', reason: 'fix', round: 1, rootCause: ['mirror-file'] }]);
    expect(ok.out).not.toContain('No root cause recorded');

    // Without --root-cause: the round still starts, one hint line names the keys, no rootCause is saved.
    const none = run('resume', 'B', '--reason', 'fix');
    expect(none.error).toBe('');
    expect(none.code).toBe(0);
    expect(none.out).toContain(`No root cause recorded. Next time add --root-cause <key>[,<key>]: ${KEYS}.`);
    // LANG-LOCKS-1: a new agent in a repo without Vitest and without tests.runFiles is told no command.
    const promptB = fs.readFileSync(path.join(scratch, 'prompt-B-r1.md'), 'utf8');
    expect(promptB).toContain('Run before you report');
    expect(promptB).not.toContain('npx vitest');
    const b = find('B').resumed as Record<string, unknown>[];
    expect(b).toHaveLength(1);
    expect(b[0].rootCause).toBeUndefined();
    expect(fixRows().find((r) => r.task === 'B').rootCause).toBeUndefined();
    // A stated cause has no source; the inferred one is checked in round 2 of the test above and in fixCause.test.ts.
    expect(fixRows().find((r) => r.task === 'A').rootCauseSource).toBeUndefined();
  });
});
