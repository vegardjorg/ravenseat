// =============================================================
// partialAgreeFlow.test.ts: receive's PARTIAL hint and merge's PARTIAL check follow one rule (FR-98, PARTIAL-AGREE-1),
// through the real CLI.
//
// Locks: (1) merge.autoAgreed on, no open owner block and no open review item: receive says partial-auto and merge takes
// the finished part in with no --allow-partial; (2) a PARTIAL with an owner question (receive opens track-question):
// receive does NOT promise partial-auto, it names the open question and --allow-partial, and merge stops the same way;
// (3) a PARTIAL with an open review item: receive names the items, not a plain partial-auto, and merge stops on them.
// Before the fix receive judged the task as it was BEFORE its own record (the question block it opens was not seen), so
// it promised partial-auto and merge then stopped with "On the owner's word only: --allow-partial".
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT) with an injected merge runner, as
// reviewItemsFlow.test.ts. Never the main repo or queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithWorktree } from './fixtures/gitTemplate';

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const PARTIAL = (questions: number) =>
  `RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=${questions} edge=-`;

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A temporary project: develop, and a running class K track queue/A in a worktree that adds lib/A.ts. */
function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-partial-agree-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(scratch);
  copyRepoWithWorktree(repo, worktree, {
    branch: 'develop',
    files: { 'src/routes.ts': 'export const routes = [];\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
  };
  const file = path.join(folder, 'queue.json');
  fs.writeFileSync(file, JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', review: { requireFindings: false }, merge: { partialSplit: false } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      'export default (x) => {',
      "  if (x.step === 'merge') spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
      "  return { code: 0, out: '' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: runner,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(f, later, later);
  };
  const patch = (fn: (t: Task) => void) => {
    const q = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: Task[] };
    fn(q.tasks.find((x) => x.id === 'A') as Task);
    fs.writeFileSync(file, JSON.stringify(q));
  };
  const find = () => (JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: Task[] }).tasks.find((x) => x.id === 'A') as Task;
  return { run, report, patch, find };
}

describe('PARTIAL: receive and merge follow one rule (FR-98)', () => {
  it('no owner block, no open review item: receive says partial-auto and merge takes it in without --allow-partial', () => {
    const p = project();
    p.report(`${PARTIAL(0)}\n\n# Report A\n\n## Owner questions\nnone\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/merge\.autoAgreed is on: ravenseat merge A takes the finished part in as partial-auto/);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/PARTIAL-AUTO: merging the finished part of A/);
    expect(p.find()).toMatchObject({ status: 'review', delivered_partial: true });
  });

  it('an owner question from the track: receive names it and --allow-partial, and merge stops the same way', () => {
    const p = project();
    p.report(`${PARTIAL(1)}\n\n# Report A\n\n## Owner questions\n- Should A keep the old format?\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(p.find().blocks).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'track-question' })]));
    expect(r.all).not.toMatch(/takes the finished part in as partial-auto/);
    expect(r.all).toMatch(/A delivered PARTIAL: .*waits on the owner's answer.*merge A --allow-partial/);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.all).toContain('--allow-partial');
    expect(p.find().status).toBe('review');
  });

  it('an open review item: receive says it stops the merge first, and merge stops on it', () => {
    const p = project();
    p.patch((t) => {
      t.review_items = [
        { key: 'reviewer-x#1:F1', status: 'open', severity: 'M', mark: null, text: 'Fix the null check.', reviewer: 'reviewer-x', round: 1, disposition: null },
      ];
    });
    p.report(`${PARTIAL(0)}\n\n# Report A\n\n## Owner questions\nnone\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A delivered PARTIAL: .*1 open review item\(s\) stop the merge first/);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/open review item/);
  });
});
