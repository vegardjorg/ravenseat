// =============================================================
// reviewItemsFlow.test.ts: reviewer findings as items that stop `done`, and the merge gate (lib/reviewItems.js,
// cli/reviewItem.mjs), through the real CLI.
//
// Locks: (1) merge stops when a reviewer receive chose has no FINDINGS report after that receive, and when the newest
// report has H>0, with nothing merged; (2) `--allow-unreviewed` merges past it and logs "unreviewed-overridden";
// (3) merge records every FINDING line as an item keyed <reviewer>#<round>:<code>, and the done step refuses while one
// is open, naming the commands; (4) `review-item` refuses a mechanical item placed in a task and a rejection without a
// sentence, closes one with a commit on the base, one with a rejection and the deferrable LOWs with --defer-all-L into
// one new batch task; (5) `merge --resume` then sets the task done; (6) every close writes one finding log row with the
// disposition, and an L row does not count; (7) `set <id> done` refuses with an open item, and reviewItems.stop false
// lets it pass and says so; (8) a track worktree cannot close items.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER), a temporary git repo (QUEUE_GIT) with a worktree for the track
// branch, reviewer transcripts in QUEUE_TRANSCRIPTS and an injected merge runner (QUEUE_MERGE_RUNNING), as
// wiringFlow.test.ts. Never the main repo or queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from './fixtures/gitTemplate';

type Item = {
  key: string;
  status: string;
  mark: string | null;
  disposition: { kind: string; ref: string; note?: string } | null;
};
type Task = Record<string, unknown> & {
  id: string;
  status: string;
  review_items?: Item[];
  review_at?: string;
};

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary)
    fs.rmSync(m, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 300,
    });
});

/** A temporary project: a repo on develop, a class D track branch queue/A in a worktree that adds lib/A.ts. */
function project(config: object = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-review-items-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  const transcripts = path.join(folder, 'transcripts');
  const timeLog = path.join(folder, 'times.jsonl');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  // SPD-4: a copy of a per-worker template (develop with src/routes.ts, queue/A with lib/A.ts) instead of init + 5 git calls.
  copyRepo(repo, {
    branch: 'develop',
    files: { 'src/routes.ts': 'export const routes = [];\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'D',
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
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({
      created: task.started,
      limits: {},
      next_migr: 3600,
      resolved: [],
      tasks: [task],
    }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      'export default (x) => {',
      "  if (x.step === 'merge') spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
      "  if (x.step === 'done') { const r = spawnSync(x.cmd, x.args, { encoding: 'utf8', env: process.env }); return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; }",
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
    QUEUE_TIME_LOG: timeLog,
    QUEUE_TRANSCRIPTS: transcripts,
    QUEUE_MERGE_RUNNING: runner,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (args: string[], cwd = folder) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd,
    });
    return {
      code: r.status,
      out: r.stdout ?? '',
      error: r.stderr ?? '',
      all: `${r.stdout ?? ''}${r.stderr ?? ''}`,
    };
  };
  const queue = () =>
    JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as {
      tasks: Task[];
    };
  const find = (id = 'A') => queue().tasks.find((x) => x.id === id) as Task;
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(f, later, later);
  };
  /** A reviewer that answered: its done row in the time log and its transcript with the answer. */
  const reviewer = (agent: string, type: string, answer: string, time: string) => {
    fs.appendFileSync(
      timeLog,
      `${JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: agent, agent_type: type, tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' })}\n`,
    );
    const dir = path.join(transcripts, 'sess-1', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const row = {
      type: 'assistant',
      message: { content: [{ type: 'text', text: answer }] },
    };
    fs.writeFileSync(path.join(dir, `agent-${agent}.jsonl`), `${JSON.stringify(row)}\n`);
  };
  const findingRows = () => {
    const f = path.join(folder, 'findings.jsonl');
    return fs.existsSync(f)
      ? fs
          .readFileSync(f, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  };
  return {
    folder,
    repo,
    worktree,
    timeLog,
    g,
    run,
    find,
    report,
    reviewer,
    findingRows,
  };
}

const after = (iso: string | undefined, min: number) => new Date(Date.parse(iso ?? '') + min * 60_000).toISOString();

const REVIEW = [
  'FINDINGS H=0 M=1 L=2',
  'FINDING M1 M mechanical unchecked-error @ lib/A.ts:1 | the value is exported without a check',
  'FINDING L1 L defer time-zone @ lib/A.ts:1 | the day boundary uses local time',
  'FINDING L2 L before-merge - @ - | the new setting is missing from the docs table',
].join('\n');

describe('the merge gate and the review items', () => {
  it('stops without the chosen review and on H>0, then records items, refuses done, closes each, and done passes', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const rec = p.run(['receive', 'A']);
    expect(rec.code, rec.all).toBe(0);
    const at = p.find().review_at;
    expect(p.find().review_reviewers).toEqual(['reviewer']);

    // (1) No report from the chosen reviewer: nothing merged.
    const tip = p.g(['rev-parse', 'develop']);
    const m0 = p.run(['merge', 'A', '--without-fill']);
    expect(m0.code).not.toBe(0);
    expect(m0.all).toMatch(/STOP: A is not merged: no FINDINGS report after the last receive from reviewer/);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);

    // A HIGH in the newest review stops too.
    p.reviewer(
      'rev1',
      'reviewer',
      'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check',
      after(at, 1),
    );
    const m1 = p.run(['merge', 'A', '--without-fill']);
    expect(m1.code).not.toBe(0);
    expect(m1.all).toMatch(/HIGH finding\(s\) in the newest review: reviewer H=1/);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);

    // A newer review without H: the items are recorded, and merge stops on the open ones BEFORE any git step
    // (IN-10 #38/#41), with the list and the command per item, also in the merge log.
    p.reviewer('rev2', 'reviewer', REVIEW, after(at, 2));
    const m2 = p.run(['merge', 'A', '--without-fill']);
    expect(m2.code).not.toBe(0);
    expect(m2.all).toMatch(/NOT DONE: A has \d+ open review item/);
    expect(m2.all).toMatch(/Nothing was merged/);
    expect(m2.all).toContain('review-item A reviewer#1:M1 --commit <sha>');
    expect(m2.all).toContain('review-item A --defer-all-L');
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find().status).toBe('review');
    const mergeLog = fs.readFileSync(path.join(p.folder, 'scratch', 'merge-A.log'), 'utf8');
    expect(mergeLog).toContain('review-item A reviewer#1:M1 --commit <sha>');
    const keys = (p.find().review_items ?? []).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['reviewer#1:H1', 'reviewer#1:M1', 'reviewer#1:L1', 'reviewer#1:L2']));
    // The fix is a commit on the track branch, not yet on the base: it closes the item before merge.
    const fixSha = p.g(['rev-parse', 'queue/A']);

    // (4) The mechanical one cannot go to a task; a rejection needs a sentence.
    expect(p.run(['review-item', 'A', 'reviewer#1:M1', '--task', 'A']).all).toMatch(/mechanical.*--commit or --reject/);
    expect(p.run(['review-item', 'A', 'reviewer#1:L2', '--reject', 'false-positive']).all).toMatch(/--note/);
    // A track worktree cannot close one.
    expect(p.run(['review-item', 'A', 'reviewer#1:L2', '--reject', 'wont-fix', '--note', 'x'], p.worktree).all).toMatch(
      /track worktree/,
    );

    const c1 = p.run(['review-item', 'A', 'reviewer#1:M1', '--commit', fixSha]);
    expect(c1.code, c1.all).toBe(0);
    const c0 = p.run(['review-item', 'A', 'reviewer#1:H1', '--commit', fixSha]);
    expect(c0.code, c0.all).toBe(0);
    const c3 = p.run(['review-item', 'A', '--defer-all-L']);
    expect(c3.code, c3.all).toBe(0);
    expect(c3.all).toMatch(/placed in A-RV1 \(new review-rest task\)/);
    const rest = p.find('A-RV1');
    expect(rest).toMatchObject({ batched: true, labels: ['review-rest'] });
    expect(String(rest.mission)).toContain('reviewer#1:L1 lib/A.ts:1: the day boundary uses local time');
    // A LOW before-merge item can go to a task, with a required reason (IN-10 #38).
    expect(p.run(['review-item', 'A', 'L2', '--task', 'A-RV1']).all).toMatch(/--note/);
    const c2 = p.run(['review-item', 'A', 'L2', '--task', 'A-RV1', '--note', 'a docs line, it can wait for the rest task']);
    expect(c2.code, c2.all).toBe(0);

    const items = p.find().review_items ?? [];
    expect(items.every((x) => x.status === 'closed')).toBe(true);
    expect(items.find((x) => x.key === 'reviewer#1:L1')?.disposition).toEqual({
      kind: 'batch',
      ref: 'A-RV1',
    });
    expect(items.find((x) => x.key === 'reviewer#1:L2')?.disposition).toMatchObject({ kind: 'task', ref: 'A-RV1' });

    // (6) One finding log row per close; L does not count.
    const rows = p.findingRows();
    expect(rows.map((r) => r.item).sort()).toEqual([
      'reviewer#1:H1',
      'reviewer#1:L1',
      'reviewer#1:L2',
      'reviewer#1:M1',
    ]);
    expect(rows.find((r) => r.item === 'reviewer#1:M1')).toMatchObject({
      caught_by: 'review:reviewer',
      counts: true,
      disposition: { kind: 'fixed' },
    });
    expect(rows.find((r) => r.item === 'reviewer#1:L2')).toMatchObject({
      counts: false,
      disposition: { kind: 'task', ref: 'A-RV1' },
    });

    // (5) merge now runs every step to done.
    const m3 = p.run(['merge', 'A', '--without-fill']);
    expect(m3.code, m3.all).toBe(0);
    expect(p.find().status).toBe('done');
    // About 14 s alone, but some 20 CLI runs in a row: 67.6 s in the 13.12 full gate under load went past the 60 s default.
  }, 180_000);

  it('--allow-unreviewed merges past a missing review and logs it', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const m = p.run(['merge', 'A', '--without-fill', '--allow-unreviewed']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/unreviewed-overridden/);
    expect(fs.readFileSync(p.timeLog, 'utf8')).toMatch(/"event":"unreviewed-overridden"/);
    expect(p.find().status).toBe('done');
  });

  it('review.requireFindings false turns the gate off', () => {
    const p = project({ review: { requireFindings: false } });
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  });
});

describe('items before the merge (IN-10 #44)', () => {
  it('review-item reads the reviewers in, so items can be listed and closed before merge, and reading twice adds nothing', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    const tip = p.g(['rev-parse', 'develop']);
    // No merge has run: the list reads the reviewer's answer in.
    const l1 = p.run(['review-item', 'A']);
    expect(l1.code, l1.all).toBe(0);
    expect(l1.all).toMatch(/A: 3 open of 3 review item/);
    // Read again: the same three, no duplicates.
    expect(p.run(['review-item', 'A']).all).toMatch(/A: 3 open of 3 review item/);
    expect((p.find().review_items ?? []).length).toBe(3);
    // Closed before merge: a rejection and the deferrable LOW.
    const c = p.run(['review-item', 'A', 'L2', '--reject', 'false-positive', '--note', 'the table has it already']);
    expect(c.code, c.all).toBe(0);
    const d = p.run(['review-item', 'A', '--defer-all-L']);
    expect(d.code, d.all).toBe(0);
    expect(d.all).toMatch(/placed in A-RV1/);
    expect(p.find().review_items?.filter((x) => x.status === 'open').map((x) => x.key)).toEqual(['reviewer#1:M1']);
    // Nothing of this touched git.
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
  });
});

describe('a whole round with one commit (IN-10c #1)', () => {
  it('--round <n> --commit <sha> closes every open item of the round it can, one line each, and names the rest', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    // A commit that changes another file: only the item without a file closes; the two on lib/A.ts are named.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 1;\n');
    p.g(['add', '--', 'lib/other.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'chore: other'], p.worktree);
    const other = p.g(['rev-parse', 'queue/A']);
    const r1 = p.run(['review-item', 'A', '--round', '1', '--commit', other]);
    expect(r1.code, r1.all).toBe(0);
    expect(r1.all).toMatch(/A reviewer#1:L2 closed: fixed/);
    expect(r1.all).toMatch(/not closed: reviewer#1:M1 .*does not change lib\/A\.ts/);
    expect(r1.all).toMatch(/not closed: reviewer#1:L1 /);
    expect(r1.all).toMatch(/1 of 3 open item\(s\) of round 1 closed/);
    // The fix commit on lib/A.ts closes the other two in the same call.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    const fix = p.g(['rev-parse', 'queue/A']);
    const r2 = p.run(['review-item', 'A', '--round', '1', '--commit', fix]);
    expect(r2.code, r2.all).toBe(0);
    expect(r2.all).toMatch(/A reviewer#1:M1 closed: fixed/);
    expect(r2.all).toMatch(/A reviewer#1:L1 closed: fixed/);
    expect(r2.all).toMatch(/no open review items/);
    expect(p.findingRows().map((r) => r.item)).toEqual(['reviewer#1:L2', 'reviewer#1:M1', 'reviewer#1:L1']);
    // A round with nothing open, and a round that is not a number, are said.
    expect(p.run(['review-item', 'A', '--round', '1', '--commit', fix]).all).toMatch(/no open review items in round 1/);
    expect(p.run(['review-item', 'A', '--round', 'x', '--commit', fix]).code).not.toBe(0);
  });
});

describe('many findings placed in one call (IN-10c #3)', () => {
  it('--map places each finding in a task, the batch queue or a commit, and an unknown key or task changes nothing', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    // A second deferrable LOW, and an unfinished task T to place one in.
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const a = q.tasks[0];
    a.review_items.push({ ...a.review_items.find((x: Item) => x.key === 'reviewer#1:L1'), key: 'reviewer#1:L3', code: 'L3', file: 'lib/c.ts', line: 2, text: 'a low in c' });
    q.tasks.push({ ...a, id: 'T', title: 'Task T', status: 'waiting', branch: undefined, started: undefined, owned_files: ['lib/t.ts'], review_items: [] });
    fs.writeFileSync(file, JSON.stringify(q));
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    const fix = p.g(['rev-parse', 'queue/A']);
    // The registration each call makes rewrites the file in the queue's own form: compare the tasks from here on.
    expect(p.run(['review-item', 'A']).code).toBe(0);
    const tasks = () => JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).tasks);
    const before = tasks();

    // All or nothing: an unknown key, an unknown task, or a mechanical item sent to a task refuses the whole map.
    for (const bad of [
      `reviewer#1:M1=fixed:${fix},reviewer#1:Z9=batch`,
      `reviewer#1:M1=fixed:${fix},reviewer#1:L1=NOPE`,
      `reviewer#1:M1=T,reviewer#1:L1=batch`,
    ]) {
      const r = p.run(['review-item', 'A', '--map', bad]);
      expect(r.code, bad).not.toBe(0);
      expect(r.all).toMatch(/Nothing changed/);
      expect(tasks()).toBe(before);
    }
    expect(p.run(['review-item', 'A', '--map', 'reviewer#1:Z9=batch']).all).toMatch(/Z9/);
    expect(p.run(['review-item', 'A', '--map', 'reviewer#1:L1=NOPE']).all).toMatch(/no task NOPE/);

    const ok = p.run(['review-item', 'A', '--map', `reviewer#1:M1=fixed:${fix}, reviewer#1:L1=T, reviewer#1:L3=batch, reviewer#1:L2=fixed:${fix}`]);
    expect(ok.code, ok.all).toBe(0);
    const items = p.find().review_items ?? [];
    const kind = (k: string) => items.find((x) => x.key === k)?.disposition;
    expect(kind('reviewer#1:M1')).toMatchObject({ kind: 'fixed', ref: fix });
    expect(kind('reviewer#1:L2')).toMatchObject({ kind: 'fixed', ref: fix });
    expect(kind('reviewer#1:L1')).toMatchObject({ kind: 'task', ref: 'T' });
    expect(kind('reviewer#1:L3')?.kind).toBe('batch');
    expect(JSON.stringify(p.find('T').bonus)).toContain('reviewer#1:L1');
    // IN-10c #4: the bonus keeps the file and the count, for batch pack.
    expect((p.find('T').bonus as object[])[0]).toMatchObject({ files: ['lib/A.ts'], findings: 1 });
    expect(ok.all).toMatch(/no open review items/);
    expect(p.findingRows()).toHaveLength(4);
  });
});

describe('a fix in another file (IN-10c #2)', () => {
  it('--commit refuses without evidence, accepts the key in the message and --fixed-elsewhere, and logs them as fixed', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    // A commit on the track branch that changes another file and names no finding.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 1;\n');
    p.g(['add', '--', 'lib/other.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix: check in the caller'], p.worktree);
    const other = p.g(['rev-parse', 'queue/A']);
    const refused = p.run(['review-item', 'A', 'reviewer#1:M1', '--commit', other]);
    expect(refused.code).not.toBe(0);
    expect(refused.all).toMatch(/does not change lib\/A\.ts.*--fixed-elsewhere/);
    const ok = p.run(['review-item', 'A', 'reviewer#1:M1', '--commit', other, '--fixed-elsewhere', 'the check moved to the caller']);
    expect(ok.code, ok.all).toBe(0);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:M1')?.disposition).toMatchObject({
      kind: 'fixed',
      ref: other,
      note: 'fixed elsewhere: the check moved to the caller',
    });
    // A commit whose message names the key closes the LOW on lib/A.ts without touching it.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 2;\n');
    p.g(['commit', '-q', '-am', 'fix: reviewer#1:L1 day boundary in UTC'], p.worktree);
    const named = p.g(['rev-parse', 'queue/A']);
    const c = p.run(['review-item', 'A', 'reviewer#1:L1', '--commit', named]);
    expect(c.code, c.all).toBe(0);
    const rows = p.findingRows();
    expect(rows.map((r) => r.disposition?.kind)).toEqual(['fixed', 'fixed']);
    expect(rows[0].disposition.note).toBe('fixed elsewhere: the check moved to the caller');
    expect(rows[1].disposition.note).toBe('the commit message names the finding');
  });
});

describe('a fix outside git (FB-1 #72)', () => {
  it('--done "<what>" closes the item as fixed without a commit, with who and what in the item and the finding log', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    // No text: refused, nothing closed.
    const empty = p.run(['review-item', 'A', 'reviewer#1:M1', '--done', '']);
    expect(empty.code).not.toBe(0);
    expect(empty.all).toMatch(/--done needs/);
    // With another way to close: refused.
    expect(p.run(['review-item', 'A', 'reviewer#1:M1', '--done', 'x', '--reject', 'wont-fix']).code).not.toBe(0);
    const ok = p.run(['review-item', 'A', 'reviewer#1:M1', '--done', 'the alert rule was set in the dashboard', '--by', 'owner']);
    expect(ok.code, ok.all).toBe(0);
    expect(ok.out).toContain('reviewer#1:M1 closed: fixed outside-git (the alert rule was set in the dashboard)');
    const x = p.find().review_items?.find((y) => y.key === 'reviewer#1:M1');
    expect(x?.disposition).toEqual({ kind: 'fixed', ref: 'outside-git', note: 'the alert rule was set in the dashboard' });
    expect(x?.by).toBe('owner');
    const rows = p.findingRows();
    expect(rows.at(-1)?.disposition).toEqual(x?.disposition);
    const log = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).changelog ?? [];
    expect(log.some((e: { action?: string; by?: string }) => e.action === 'review-item' && e.by === 'owner')).toBe(true);
  });
});

describe('the follow-up task owns the files of its items (IN-10b #48)', () => {
  it('items from a second track add their files to the open rest task; a file another active task owns is named, not added', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    const d1 = p.run(['review-item', 'A', '--defer-all-L']);
    expect(d1.code, d1.all).toBe(0);
    const restId = /placed in (\S+) \(new review-rest task\)/.exec(d1.all)?.[1] ?? '';
    expect(p.find(restId).owned_files).toEqual(['lib/A.ts']);

    // A second track B with two deferrable LOWs, and a running task C that owns one of their files.
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const low = (code: string, at: string) => ({
      key: `reviewer#1:${code}`,
      code,
      severity: 'L',
      mark: 'defer',
      class: 'other',
      file: at.split(':')[0],
      line: Number(at.split(':')[1]),
      text: `a low at ${at}`,
      status: 'open',
      disposition: null,
      reviewer: 'reviewer',
      round: 1,
    });
    q.tasks.push(
      { ...q.tasks[0], id: 'B', branch: 'queue/B', status: 'review', owned_files: ['lib/B.ts'], review_items: [low('L1', 'lib/B.ts:3'), low('L2', 'src/c.ts:1')] },
      { ...q.tasks[0], id: 'C', branch: 'queue/C', status: 'running', owned_files: ['src/c.ts'], review_items: [] },
    );
    fs.writeFileSync(file, JSON.stringify(q));
    const d2 = p.run(['review-item', 'B', '--defer-all-L']);
    expect(d2.code, d2.all).toBe(0);
    expect(d2.all).toContain(`placed in ${restId}`);
    expect(p.find(restId).owned_files).toEqual(['lib/A.ts', 'lib/B.ts']);
    expect(d2.all).toMatch(/src\/c\.ts is owned by C/);
    // IN-10b #46: the title names both source tracks; IN-10c #5: and counts the findings its mission now holds.
    expect(p.find(restId).title).toBe('Review rest from A, B: 3 deferred finding(s)');
    const mission = String(p.find(restId).mission);
    expect(mission).toContain('reviewer#1:L1 lib/B.ts:3');
    expect(mission).toContain('reviewer#1:L2 src/c.ts:1');
    expect(p.find(restId).bonus).toBeUndefined();
  });
});

describe('a fix round after the review (IN-10 #45, #41)', () => {
  it('--defer-all-L skips a LOW whose line a later branch commit changed, and a green delta review closes the fixed M', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const reviewed = p.g(['rev-parse', 'queue/A']);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')).toMatchObject({ sha: reviewed });

    // The fix round changes lib/A.ts:1 in a commit on the track branch.
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    // The resume detached the old worktree (WT-FREE-B); the new agent's prepare-track --continue re-attaches it.
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    const fix = p.g(['rev-parse', 'queue/A']);

    // L1 sits on the changed line: skipped and named, not moved to a batch task.
    const d = p.run(['review-item', 'A', '--defer-all-L']);
    expect(d.code, d.all).toBe(0);
    expect(d.all).toMatch(/skipped reviewer#1:L1/);
    expect(p.find('A-RV1')).toBeUndefined();
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')?.status).toBe('open');

    // The delta review after the fix round reports no H and no M: the M of round 1 is closed as fixed at the tip.
    p.report(`${RES}\n\n# Report A, fix round\n`);
    const r2 = p.run(['receive', 'A']);
    expect(r2.code, r2.all).toBe(0);
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 1));
    const l = p.run(['review-item', 'A']);
    expect(l.code, l.all).toBe(0);
    const m1 = p.find().review_items?.find((x) => x.key === 'reviewer#1:M1');
    expect(m1?.status).toBe('closed');
    expect(m1?.disposition).toMatchObject({ kind: 'fixed', ref: fix });
    // The LOWs are not the delta review's to judge: they stay open.
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')?.status).toBe('open');
  });

  it('reviewItems.deltaClose false leaves the items of a green delta review open', () => {
    const p = project({ reviewItems: { deltaClose: false } });
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    p.report(`${RES}\n\n# Report A, fix round\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 1));
    expect(p.run(['review-item', 'A']).code).toBe(0);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:M1')?.status).toBe('open');
  });
});

describe('set done and the stop switch', () => {
  it('set done refuses with an open item; reviewItems.stop false lets it pass and says so', () => {
    for (const stop of [true, false]) {
      const p = project(stop ? {} : { reviewItems: { stop: false } });
      p.report(`${RES}\n\n# Report A\n`);
      expect(p.run(['receive', 'A']).code).toBe(0);
      p.reviewer('rev1', 'reviewer', REVIEW, after(p.find().review_at, 1));
      // resume --reason fix records the items too (before any merge).
      p.run(['resume', 'A', '--reason', 'fix']);
      expect((p.find().review_items ?? []).length).toBe(3);
      const s = p.run(['set', 'A', 'done']);
      if (stop) {
        expect(s.code).not.toBe(0);
        expect(s.all).toMatch(/NOT DONE: A has 3 open review item/);
      } else {
        expect(s.code, s.all).toBe(0);
        expect(s.all).toMatch(/REVIEW ITEM STOP OFF/);
      }
    }
  });
});
