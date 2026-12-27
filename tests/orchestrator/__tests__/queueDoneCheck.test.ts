// =============================================================
// queueDoneCheck.test.ts: the done command (done_when) and the fix-round cap through queue.mjs.
//
// Locks: (1) `receive` runs the done command in the track's worktree before any review: red gives the blocker gate-red,
// only the tail of the output, and a fix round whose brief carries that tail; (2) at the cap (maxFixRounds / max_fix_rounds)
// a red done command alone (a code error, ERR-ROUTE-1) starts the next round with a note line; with an architecture
// finding on the task the next fix round is not started: the task gets a registered owner question in waiting_on and the blocker
// owner-question (exit 8), and a resolved question allows one more round; (3) a green command lets receive go on, and
// `merge` does not run it again on the same tip but does after a new commit; (4) `edit` validates and removes the field.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER), a temporary git repo (QUEUE_GIT) with a worktree for the track
// branch, and an injected merge runner (QUEUE_MERGE_RUNNING), as queueAdopt.test.ts. Never the main repo or the real queue.
// The commands are tiny `node -e` scripts (cmd.exe and POSIX shells read them the same).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[]; question?: Record<string, { text: string }>; resolved?: string[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
// Red: prints a "secret" first (built at run time, so the command text itself does not contain it) and many lines
// after it, so the kept tail (5 lines in this config) cannot hold it.
const RED = `node -e "console.log('SECRET'+'-EARLY');for(let i=0;i<60;i++)console.log('fail line '+i);process.exit(1)"`;
// Green only where lib/A.ts exists: in the track's worktree, not in the main tree (which is on the base branch).
const GREEN = `node -e "process.exit(require('fs').existsSync('lib/A.ts')?0:1)"`;

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('queue.mjs receive, resume and merge with a done command', () => {
  it('red gives a fix round with the tail, the cap gives an owner question, green goes on to merge', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-done-cli-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const worktree = path.join(folder, 'wt-A');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[], cwd = repo) =>
      execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'develop']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    g(['branch', 'queue/A']);
    // The track's worktree has the branch checked out (as an agent's worktree does when it delivers).
    g(['worktree', 'add', '-q', worktree, 'queue/A']);
    fs.mkdirSync(path.join(worktree, 'lib'));
    fs.writeFileSync(path.join(worktree, 'lib', 'A.ts'), 'export const a = 1;\n');
    g(['add', '--', 'lib/A.ts'], worktree);
    g(['commit', '-q', '-m', 'feat: A'], worktree);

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
      done_when: RED,
    };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(
      configFile,
      JSON.stringify({ baseBranch: 'develop', doneCheck: { timeoutSec: 60, tailLines: 5 }, maxFixRounds: 1 }),
    );
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    // The merge runner: every step green, no migration push or gate. The merge step merges for real: ravenseat merge checks
    // that the track tip is in the base (review 2026-11-02, M6).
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
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
        // Outside any git tree: the done lock refuses edits from a track worktree (the cwd on a queue/ branch).
        cwd: folder,
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
    // Edits the live queue in place (not a seed: the task is already there from add and receive).
    const writeQueue = (q: Queue) => fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify(q),
    );
    const find = () => queue().tasks[0];
    const report = (dir: string, text: string) => {
      fs.mkdirSync(path.join(scratch, dir), { recursive: true });
      const f = path.join(scratch, dir, 'track-result.md');
      fs.writeFileSync(f, text);
      const later = Date.now() / 1000 + 60 * (dir.length + 1);
      fs.utimesSync(f, later, later);
    };

    // ---- edit validates the field (the same rule as add); the task is running, so only the owner may edit it ----
    expect(run('edit', 'A', '--json', JSON.stringify({ done_when: '' }), '--by', 'owner').error).toContain('done_when must be a non-empty');
    expect(run('edit', 'A', '--json', JSON.stringify({ max_fix_rounds: 99 })).error).toContain('max_fix_rounds must be');

    // ---- 1. The track says DONE, the done command is red: a fix round, not a review ----
    report('A', `${RES}\n\n# Report A\n`);
    const m1 = run('receive', 'A');
    expect(m1.code).toBe(1);
    expect(m1.out).toContain('DONE COMMAND (receive) for A in ');
    expect(m1.out).toContain('NOT DONE');
    expect(m1.out).toContain('RESUME A-r1 (fix)');
    expect(m1.out).not.toContain('SECRET-EARLY');
    expect(find()).toMatchObject({
      status: 'review',
      done_check: { ok: false, exit: 1, step: 'receive' },
      // A red receive counts the commits too, so merge never reads an earlier round's count.
      received_commits: 1,
      resumed: [{ round: 1, reason: 'fix' }],
    });
    expect((find().blocks as { code: string; to?: string }[]).find((b) => !b.to)?.code).toBe('gate-red');
    // The finding log (lib/findingSources.js): one done-check row for the red run, with the task and a short excerpt
    // from the tail, never the output's early lines.
    const findingsFile = path.join(folder, 'findings.jsonl');
    const findingRows = () =>
      fs.existsSync(findingsFile)
        ? fs.readFileSync(findingsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
        : [];
    expect(findingRows()).toMatchObject([{ caught_by: 'done-check', severity: 'M', task: 'A', class: 'other', counts: false }]);
    expect(fs.readFileSync(findingsFile, 'utf8')).not.toContain('SECRET-EARLY');
    const tailFile = path.join(scratch, 'done-A.md');
    expect(fs.readFileSync(tailFile, 'utf8')).toContain('fail line 59');
    expect(fs.readFileSync(tailFile, 'utf8')).not.toContain('SECRET-EARLY');
    const p1 = fs.readFileSync(path.join(scratch, 'prompt-A-r1.md'), 'utf8');
    expect(p1).toContain('The done command is RED (exit 1)');
    expect(p1).toContain('fail line 59');
    // doneCheck.tailLines is retired (SETTINGS-CUT-B): the tail is always the last 40 lines (20..59).
    expect(p1).toContain('fail line 20');
    expect(p1).not.toContain('fail line 19');
    expect(p1).not.toContain('SECRET-EARLY');
    // The mission itself states the done command, so the agent runs it before it reports.
    expect(p1).toContain('**Done command (binding):**');

    // ---- 2. The fix round delivers, still red: the cap (1) is reached, but a red done command is a code error
    // (ERR-ROUTE-1, errorRoute.mode auto): round 2 starts with one note line and no owner question ----
    // The fix round commits (a round that commits nothing is a tip plateau, which still asks the owner).
    g(['switch', '-q', 'queue/A'], worktree);
    fs.writeFileSync(path.join(worktree, 'lib', 'A1.ts'), 'export const a1 = 1;\n');
    g(['add', '--', 'lib/A1.ts'], worktree);
    g(['commit', '-q', '-m', 'fix: A round 1'], worktree);
    report('A-r1', `${RES}\n\n# Fix round 1\n`);
    const m2a = run('receive', 'A');
    expect(m2a.out).toContain('Fix round 2 past the cap (1) without an owner question: the causes are code');
    expect(m2a.out).toContain('RESUME A-r2 (fix)');
    expect(queue().question?.['A.fixcap1']).toBeUndefined();
    g(['switch', '-q', 'queue/A'], worktree);
    // A reviewer finding that needs the owner's call (class architecture) is on the task: the next red asks.
    const withItem = queue();
    withItem.tasks[0].review_items = [
      { key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: 'architecture', text: 'Moves a module boundary.', status: 'open', reviewer: 'reviewer', round: 1 },
    ];
    writeQueue(withItem);
    report('A-r2', `${RES}\n\n# Fix round 2\n`);
    const m2 = run('receive', 'A');
    expect(m2.code).toBe(8);
    expect(m2.out).toContain('FIX-ROUND CAP: A has had 2 fix round(s) (cap 1)');
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r3.md'))).toBe(false);
    const q = queue();
    expect(q.question?.['A.fixcap2']?.text).toMatch(/2 fix round\(s\).*still not done.*needs your call \(architecture\)/);
    expect(find().waiting_on).toEqual(['A.fixcap2']);
    expect((find().blocks as { code: string; to?: string }[]).find((b) => !b.to)?.code).toBe('owner-question');
    // resume by hand is refused the same way while the question is open.
    expect(run('resume', 'A', '--reason', 'fix').code).toBe(8);
    // A context continuation is not a fix round: the cap does not apply.
    expect(run('resume', 'A', '--reason', 'context').code).toBe(0);

    // ---- 3. The owner answers: exactly one more round, with the answer in the brief ----
    expect(run('resolve', 'A.fixcap2', '--answer', 'Use the cache, not a retry.').code).toBe(0);
    // U2 (audit P0-4.1): the answer closes the owner-question block (registered), so the task does not sit in review.
    expect((find().blocks as { code: string; to?: string; registered?: string[] }[]).filter((b) => !b.to)).toEqual([]);
    expect((find().blocks as { code: string; registered?: string[] }[]).find((b) => b.code === 'owner-question')?.registered).toEqual(['A.fixcap2']);
    const r3 = run('resume', 'A', '--reason', 'fix');
    expect(r3.code).toBe(0);
    expect(r3.out).toContain("allowed by the owner's answer to A.fixcap2");
    // The fix round's resume detached the old worktree (WT-FREE-B); the new agent's prepare-track --continue re-attaches it.
    g(['switch', '-q', 'queue/A'], worktree);
    const round = (find().resumed as { round: number }[]).at(-1)?.round;
    const p3 = fs.readFileSync(path.join(scratch, `prompt-A-r${round}.md`), 'utf8');
    expect(p3).toContain('Use the cache, not a retry.');
    expect(p3).toContain('fail line 59');
    // The architecture finding is still open, so the next fix round needs a new answer (A.fixcap3). ASK-ONCE-1: while the
    // track's own question is open it is registered but not shown, and the answer to that one shows it.
    const asks = queue();
    asks.question = { ...asks.question, 'Q-OWN': { type: 'question', text: 'Keep the boundary?', track: 'A', added_at: new Date().toISOString() } };
    writeQueue(asks);
    const held = run('resume', 'A', '--reason', 'fix');
    expect(held.code).toBe(8);
    expect(held.out).toContain("Do not ask A.fixcap3 yet: the task's own track asks first (Q-OWN)");
    expect(held.out).not.toContain('Ask the owner at the end of the round');
    expect(queue().question?.['A.fixcap3']).toBeTruthy();
    expect(run('question').out).toContain('open, shown when Q-OWN is answered');
    const decideIds = () => JSON.parse(run('decide', '--json').out).items.map((x: { id: string }) => x.id);
    expect(decideIds()).toContain('Q-OWN');
    expect(decideIds()).not.toContain('A.fixcap3');
    expect(run('resolve', 'Q-OWN', '--answer', 'Keep it.').code).toBe(0);
    expect(decideIds()).toContain('A.fixcap3');
    // The owner settled the design call: the finding is closed, so it no longer holds the merge.
    const settled = queue();
    settled.tasks[0].review_items = [];
    writeQueue(settled);

    // ---- 4. Green: receive goes on to the review package, merge does not run it again on the same tip ----
    expect(run('edit', 'A', '--json', JSON.stringify({ done_when: GREEN }), '--by', 'owner').code).toBe(0);
    report(`A-r${round}`, `${RES}\n\n# Fix round ${round}\n`);
    const m4 = run('receive', 'A');
    expect(m4.error).toBe('');
    expect(m4.code).toBe(0);
    expect(m4.out).toContain('Done command GREEN');
    expect(m4.out).toContain('A: review');
    expect(find().done_check).toMatchObject({ ok: true, exit: 0, step: 'receive' });
    const mg1 = run('merge', 'A', '--without-fill');
    expect(mg1.code).toBe(0);
    expect(mg1.out).toMatch(/Done command green at [0-9a-f]{12} \(receive/);
    expect(mg1.out).not.toContain('DONE COMMAND (merge)');
    // A new commit on the branch: merge runs it again.
    fs.writeFileSync(path.join(worktree, 'lib', 'B.ts'), 'export const b = 2;\n');
    g(['add', '--', 'lib/B.ts'], worktree);
    g(['commit', '-q', '-m', 'feat: B'], worktree);
    const mg2 = run('merge', 'A', '--without-fill');
    expect(mg2.code).toBe(0);
    expect(mg2.out).toContain('DONE COMMAND (merge)');
    expect(find().done_check).toMatchObject({ ok: true, step: 'merge' });
    // Three red runs (receive and the two fix rounds' receives) gave three rows; the green runs gave none.
    expect(findingRows().map((r) => r.caught_by)).toEqual(['done-check', 'done-check', 'done-check']);

    // ---- 5. null removes the field ----
    expect(run('edit', 'A', '--json', JSON.stringify({ done_when: null, max_fix_rounds: null }), '--by', 'owner').code).toBe(0);
    expect('done_when' in find()).toBe(false);
    // One long flow of many queue.mjs processes: 54 s alone on Windows, so the shared 60 s limit is too close.
  }, 180_000);
});
