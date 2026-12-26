// =============================================================
// reviewClassKFlow.test.ts: review.classK off, through the real receive and merge (one CLI smoke test).
//
// A K task with a label and a criterion that each start a reviewer: a delivery whose quick gate shows no test count keeps
// them, and the same delivery with real tests green gets none, says so in one line, and is merged as verified. The rules
// are unit tested in lib/__tests__/controls.test.ts. The merge step is injected; the gates and the queue are real.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-class-k-'));
afterAll(() => {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    /* left for the OS */
  }
});

function project() {
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    fs.writeFileSync(path.join(folder, rel), text);
  };
  const env = cleanGitEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: path.join(folder, 'runner.mjs'),
  });
  copyRepo(repo, { branch: 'develop', extraBranch: { name: 'queue/A', files: { 'a.txt': 'a\n' }, message: 'feat: A' } });
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', path.join(folder, 'wt-A'), 'queue/A'], { env, stdio: 'pipe', windowsHide: true });
  write('scratch/A/track-result.md', 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n');
  write('.github/workflows/ci.yml', 'on: push\n');
  const started = '2026-01-01T00:00:00.000Z';
  const task = {
    id: 'A', title: 'Task A', domain: 'd', class: 'K', status: 'running', mission: 'The mission.', value: 5, content_min: 60,
    depends_on: [], waiting_on: [], owned_files: ['a.txt'], started, branch: 'queue/A', migr_block: null, scratchpad: scratch,
    labels: ['visual'], acceptance: ['a.txt is there'],
  };
  write('queue.json', JSON.stringify({ created: started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }));
  write(
    'runner.mjs',
    [
      "import { spawnSync } from 'node:child_process';",
      'export default ({ step, cmd, args }) => {',
      '  const repo = process.env.QUEUE_GIT;',
      "  const r = step === 'merge'",
      `    ? spawnSync('git', ['-C', repo, ...${JSON.stringify(ID)}, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8', windowsHide: true })`,
      "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env, windowsHide: true });",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '};',
      '',
    ].join('\n'),
  );
  return {
    /** The quick gate prints `text`; review.classK is off. */
    gatePrints: (text: string) =>
      write('queue.config.json', JSON.stringify({ baseBranch: 'develop', review: { classK: false }, gates: { quick: [`node -e "console.log('${text}')"`] } })),
    run: (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
      return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    },
    task: () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0],
  };
}

describe('review.classK off, through receive and merge', () => {
  it('no test count: the reviewers come; real tests green: none, one line, and the merge goes through as verified', () => {
    const p = project();
    p.gatePrints('lint ok');
    const before = p.run('receive', 'A');
    expect(before.code, before.all).toBe(0);
    expect(p.task().review_reviewers).toEqual(['reviewer-design', 'reviewer-light', 'reviewer-gap']);
    expect(before.all).not.toContain('No reviewer:');

    p.gatePrints('Tests  3 passed (3)');
    const r = p.run('receive', 'A');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('No reviewer: class K, lint and 3 tests passed (review.classK off).');
    expect(r.all).not.toContain('No light review for');
    expect(p.task().review_reviewers).toBeUndefined();

    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.all).toBe(0);
    expect(p.task()).toMatchObject({ status: 'done', verification: { status: 'verified', checks: ['quick gates'] } });
  });
});
