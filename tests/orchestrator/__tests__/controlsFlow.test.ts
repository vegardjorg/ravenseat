// =============================================================
// controlsFlow.test.ts: a project with no gates or no CI, through the real hook and real receive and merge.
//
// Three CLI smoke tests (TEST-TRIM-1): (1) the push guard asks on a first push with no gates, with the commit
// count, never softens a forced push, and goes quiet with the setting off or with gates there; a red quick gate
// at receive starts no light review; (2) receive with no checks says so, writes the light review's prompt and turns a
// GATE line into one proposed gate task, and a reviewer's FINDINGS line makes the merge audited, on the board row too;
// (3) CI and a quick gate with real tests: no light review, a GATE line whose place the delivery tests is a
// recommendation, and the merge is verified. The rules behind each answer are unit tested in lib/__tests__/controls.test.ts,
// knownBugGate.test.ts, zeroTests.test.ts and controlsUnit.test.ts. The merge step is injected, the gates and the queue are real.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from './fixtures/gitTemplate';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(ORCH, 'queue.mjs');
const HOOK = path.join(ORCH, 'hook-push-guard.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const OK_GATE = 'node -e "process.exit(0)"';
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const BOARD = require('../../../plugin/scripts/orchestrator/lib/queueBoard.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** A temporary project: repo on develop, queue/A in a worktree with one commit, task A running. */
function project(config: Record<string, unknown> = {}, { ci = false, trackFiles = {} as Record<string, string> } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-controls-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `${RES}\n`);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // SPD-4: a copy of a per-worker template (develop with README.md, queue/A with a.txt and the track's files in the
  // same commit, as a package.json at the tip, lr1 fix round 1 #2) instead of init + 6 or more git calls.
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'a.txt': 'a\n', ...trackFiles }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  /** A CI config in the project root (QUEUE_ROOT). */
  const addCi = () => {
    fs.mkdirSync(path.join(folder, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(folder, '.github', 'workflows', 'ci.yml'), 'on: push\n');
  };
  if (ci) addCi();
  /** Writes the queue config again: one project serves several settings (each CLI or hook run reads it fresh). */
  const setConfig = (own: Record<string, unknown>) =>
    fs.writeFileSync(env.QUEUE_CONFIG as string, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, ...own }));
  setConfig(config);
  const started = '2026-01-01T00:00:00.000Z';
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({
      created: started,
      limits: {},
      next_migr: 3600,
      resolved: [],
      tasks: [
        {
          id: 'A', title: 'Task A', domain: 'dom-A', class: 'K', status: 'running', mission: 'The mission.', value: 5,
          content_min: 60, depends_on: [], waiting_on: [], owned_files: ['a.txt'], started, branch: 'queue/A',
          migr_block: null, scratchpad: scratch,
        },
      ],
    }),
  );
  // The merge step is injected (a plain git merge); the gates step runs the real gates.mjs.
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      `const ID = ${JSON.stringify(ID)};`,
      'export default ({ step, cmd, args }) => {',
      '  const repo = process.env.QUEUE_GIT;',
      "  const r = step === 'merge'",
      "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
      "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '};',
      '',
    ].join('\n'),
  );
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, QUEUE_MERGE_RUNNING: runner }, cwd: folder });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  /** The push guard's answer to a plain push of the base branch: { decision, reason } or null. */
  const push = (command = 'git push origin develop') => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_input: { command }, cwd: repo }),
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    if (!r.stdout.trim()) return null;
    const h = JSON.parse(r.stdout).hookSpecificOutput;
    return { decision: h.permissionDecision as string, reason: h.permissionDecisionReason as string };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
  const task = () => queue().tasks[0];
  const gateTasks = () => queue().tasks.filter((o: { labels?: string[] }) => o.labels?.includes('gate'));
  /** The card the board builds for task A, from the queue file the real merge wrote. */
  const card = () => {
    const q = queue();
    const columns = BOARD.board(q, q.tasks).columns as Record<string, { id: string }[]>;
    return Object.values(columns).flat().find((c) => c.id === 'A') as unknown as Record<string, unknown>;
  };
  /** The track's report: the RESULT line and one more line. */
  const report = (text: string) => fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `${RES}\n${text}\n`);
  /** A reviewer that answered with a FINDINGS line, the way the time log and the transcripts show it. `binding`: receive's line. */
  const reviewerAnswered = (type = 'reviewer-light', binding = '') => {
    const session = path.join(folder, 'transcripts', 'session1', 'subagents');
    fs.mkdirSync(session, { recursive: true });
    const time = new Date().toISOString();
    fs.writeFileSync(
      path.join(session, 'agent-revA.jsonl'),
      [
        JSON.stringify({ type: 'user', timestamp: time, message: { content: `Review rev-A\\reviewer-${type}.md for A ${binding}` } }),
        JSON.stringify({
          type: 'assistant',
          timestamp: time,
          message: { id: 'r1', role: 'assistant', content: [{ type: 'text', text: 'FINDINGS H=0 M=0 L=0 deferrable=0' }], usage: { input_tokens: 1, output_tokens: 1 } },
        }),
      ].join('\n'),
    );
    fs.appendFileSync(
      env.QUEUE_TIME_LOG as string,
      `${JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'revA', agent_type: type, tokens: { input: 1 }, model: 'claude-opus-5-5' })}\n`,
    );
  };
  return { folder, repo, worktree, g, run, push, task, gateTasks, card, report, reviewerAnswered, addCi, setConfig };
}

const lightPrompt = (p: { folder: string }) => path.join(p.folder, 'scratch', 'rev-A', 'reviewer-reviewer-light.md');

describe('the push guard with a missing control', () => {
  // One project, the config written again between the hook calls (each hook run reads it fresh).
  it('asks with no gates and the commit count, never about CI, never softens a forced push, goes quiet with the setting off or gates there; a red quick gate at receive starts no light review', () => {
    const p = project();
    const a = p.push();
    expect(a?.decision).toBe('ask');
    expect(a?.reason).toContain('1 commit(s) with no gates');
    expect(a?.reason).not.toContain('no CI config');
    expect(a?.reason).toContain('/ravenseat:kickstart');
    expect(p.push('git push --force origin develop')?.decision).toBe('deny');
    // Mode threshold: owner mode asks every push of the base (approvalAsk.test.ts); this locks the controls warning alone.
    p.setConfig({ push: { controlsWarning: false, mode: 'threshold' } });
    expect(p.push()).toBeNull();
    // PUSH-HOLDS-CUT-1: no CI config is no question of its own; owner mode still needs the owner's word, and only that.
    p.setConfig({ gates: { quick: [OK_GATE] }, push: { mode: 'threshold' } });
    expect(p.push()).toBeNull();
    p.setConfig({ gates: { quick: [OK_GATE] } });
    const word = p.push();
    expect(word?.decision).toBe('ask');
    expect(word?.reason).toMatch(/^push-guard: push\.mode is owner: /);
    expect(word?.reason).not.toContain(' Also: ');
    p.addCi();
    p.setConfig({});
    expect(p.push()?.reason).toContain('with no gates, so');
    p.setConfig({ gates: { quick: [OK_GATE] }, push: { mode: 'threshold' } });
    expect(p.push()).toBeNull();
    // LR-1 item 4: a red quick gate at receive is a fix round (cli/merge/receiveChecks.mjs doneCommandRed exits before
    // receivePackage), so no reviewer, light or full, is prepared for a red delivery.
    p.setConfig({ gates: { quick: ['node -e "process.exit(3)"'] } });
    const r = p.run('receive', 'A');
    expect(r.code).not.toBe(0);
    expect(r.all).toContain('NOT DONE');
    expect(r.all).not.toContain('Light review');
    expect(fs.existsSync(lightPrompt(p))).toBe(false);
  });
});

describe('receive and merge', () => {
  it('no checks: receive warns, prepares the light review and proposes a GATE line once (git-ignored registry named); a reviewer that answered makes the merge audited, on the board row too', () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, '.gitignore'), '.ravenseat/\n');
    p.report('GATE a fetch result used without its error');
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('NO CHECKS RAN');
    expect(r.all).toContain('Light review: no CI config, no gates');
    expect(fs.existsSync(lightPrompt(p))).toBe(true);
    expect(r.all).toContain('GATE-1 proposed');
    expect(r.all).toMatch(/\.ravenseat\/guards\.json is in a git-ignored folder, so the gate will not travel with the code/);
    expect(p.gateTasks()).toMatchObject([{ id: 'GATE-1', status: 'proposed' }]);
    expect(p.gateTasks()[0].mission).toContain('task A');
    // The same report at a second receive: still one gate task, one finding row (lib/findingSources.js, `once`).
    expect(p.run('receive', 'A').code).toBe(0);
    expect(p.gateTasks()).toHaveLength(1);
    const rows = fs
      .readFileSync(path.join(p.folder, 'findings.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(rows).toMatchObject([{ caught_by: 'gate-line', task: 'A', class: 'other', excerpt: 'a fetch result used without its error' }]);
    p.reviewerAnswered();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(m.all).toContain('AUDITED, not verified');
    expect(p.task().verification).toMatchObject({ status: 'audited', checks: ['agent review'] });
    expect(p.task().verification.sha).toBeTruthy();
    expect(p.card()).toMatchObject({ verification: 'audited', verification_checks: ['agent review'] });
  });

  it('CI and a quick gate with real tests: no light review, a GATE line whose place the delivery tests is a recommendation, and the merge is verified', () => {
    const tests = `node -e "console.log('Tests  3 passed (3)')"`;
    const p = project({ gates: { quick: [tests] } }, { ci: true });
    // A commit on the track: lib/errors.js and its test lib/errors.test.js (the regression test for the GATE place).
    fs.mkdirSync(path.join(p.worktree, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(p.worktree, 'lib', 'errors.js'), 'exports.cause = (e, d = 0) => d;\n');
    fs.writeFileSync(path.join(p.worktree, 'lib', 'errors.test.js'), "require('./errors.js');\n");
    p.g(['add', '--', 'lib/errors.js', 'lib/errors.test.js'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix: cyclic cause, with a test'], p.worktree);
    p.report('GATE unbounded recursion @ lib/errors.js:1 | a cyclic cause chain recurses forever');
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(r.all).not.toContain('NO CHECKS RAN');
    expect(r.all).not.toContain('Light review');
    expect(r.all).toContain("No light review for A: a CI config, quick gates that check something and 3 test(s) green in this delivery's quick gate.");
    expect(p.task().gate_check).toMatchObject({ ok: true, tests_seen: 3 });
    // IN-10b #54: tested place, so a recommendation and no proposal.
    expect(p.gateTasks()).toEqual([]);
    expect(r.all).toMatch(/Gate: not proposed.*lib\/errors\.test\.js/);
    expect(r.all).toMatch(/Recommendation: no gate task/);
    expect(r.all).toContain('gate "unbounded recursion" --from A --where lib/errors.js:1');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(m.all).toContain('Verified: your checks passed (quick gates)');
    expect(p.task().verification).toMatchObject({ status: 'verified', checks: ['quick gates'] });
    expect(p.card()).toMatchObject({ verification: 'verified' });
  });

  // TYPE-REVIEW-1, e2e-ok: that receive starts the reviewers of the type and merge asks what it saved is in the two commands.
  it('a task type: its gates run instead of the quick ones, its reviewer is started, and a HIGH from one that does not block is shown and stops nothing', () => {
    const site = { base: 'D', gates: ['echo the-gate-of-site'], reviews: [{ role: 'reviewer-docs', effort: 'low', blocks: false }] };
    const p = project({ gates: { quick: [OK_GATE] }, taskTypes: { site } });
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.assign(q.tasks[0], { class: 'D', type: 'site' });
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    const ran = JSON.parse(fs.readFileSync(path.join(p.folder, 'gate-evidence.json'), 'utf8')).entries.map((e: { ok: boolean; gates: string[] }) => [e.ok, e.gates]);
    expect(ran).toEqual([[true, ['echo the-gate-of-site']]]);
    expect(r.all).toContain('Reviews of task type site: reviewer-docs (effort low, does not stop the merge).');
    expect(p.task()).toMatchObject({ review_reviewers: ['reviewer-docs'], review_steps: [{ round: 1, type: 'site', quiet: ['reviewer-docs'] }] });
    const review = path.join(p.folder, 'scratch', 'rev-A');
    const binding = fs.readFileSync(path.join(review, 'reviewer-reviewer-docs.md'), 'utf8').trim().split('\n').at(-1);
    fs.writeFileSync(path.join(review, 'review-reviewer-docs-codex.md'), `FINDINGS H=1 M=0 L=0\nFINDING H1 H before-merge other @ a.txt:1 | the page is wrong\n\n${binding}\n`);
    // A commit after the receive: nobody has seen it, so the merge stops though no reviewer blocks.
    fs.writeFileSync(path.join(p.worktree, 'a.txt'), 'later\n');
    p.g(['commit', '-q', '-am', 'feat: later'], p.worktree);
    const late = p.run('merge', 'A', '--without-fill');
    expect(late.code, late.all).not.toBe(0);
    expect(late.all).toContain('review stale, receive again');
    p.g(['reset', '-q', '--hard', 'HEAD~1'], p.worktree);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/REVIEW NOTES A: 1 finding[^]*the page is wrong/);
    expect(p.task()).toMatchObject({ status: 'done', review_items: [{ severity: 'H', status: 'noted' }] });
  });

  // PLUGIN-DECIDE-2 (reviewer-security#2:L2), e2e-ok: which commit and which reports the merge asks with is in the merge itself.
  it.each([
    ['every reviewer: a reviewer that answered all the same is no review of this delivery', "f.reviewers", { none: true }, 'unverified'],
    ['reviewer-light only: the full reviewer\'s report on the merged commit makes it audited', "['reviewer-light']", { removed: ['reviewer-light'] }, 'audited'],
  ])('a plugin that removed %s', (_name, remove, choice, status) => {
    const DIR = '.ravenseat/hooks/mine';
    const p = project({ hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] }, pluginDecides: { reviewers: 'mine' }, reviewers: { K: ['reviewer'] } });
    fs.mkdirSync(path.join(p.folder, DIR), { recursive: true });
    fs.writeFileSync(path.join(p.folder, DIR, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.cjs'], events: ['after.merge'], needs: ['decide'] }));
    fs.writeFileSync(path.join(p.folder, DIR, 'index.cjs'), `const f = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));\nconsole.log(JSON.stringify({ remove: ${remove} }));\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(p.task().review_choice).toMatchObject(choice);
    p.reviewerAnswered('reviewer', `Review binding: commit ${p.g(['rev-parse', 'queue/A'])}, review round 1`);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(p.task()).toMatchObject({ status: 'done', verification: { status } });
    expect(m.all.includes('AUDITED')).toBe(status === 'audited');
  });
});
