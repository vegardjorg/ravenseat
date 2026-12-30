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
//
// TEST-CONSOL-1: the flows that close items before a merge are lifecycle scenarios: ONE project per describe (made in
// beforeAll: receive and one reviewer answer), whose `it`s run in the fixed order they are written and go on from the
// state the one before left (several findings on one track, closed with different flags in turn). A step needs the
// steps above it, so run such a describe whole, never one of its tests alone with -t. Items a later step needs open are
// put in queue.json as copies of a closed one (open again, with a key of their own), as the --map test always did.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithWorktree } from './fixtures/gitTemplate';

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
  // SPD-4: a copy of a per-worker template (develop with src/routes.ts, queue/A with lib/A.ts) instead of init + 5 git
  // calls; TEST-CONSOL-1: with the worktree of queue/A copied too, instead of a git worktree add per project.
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
  const setConfig = (c: object) => fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...c }));
  setConfig(config);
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
  // The output of the last receive: its dispatch lines are what the orchestrator starts the reviewers with.
  let lastReceive = '';
  const run = (args: string[], cwd = folder, more: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env: { ...env, ...more },
      cwd,
    });
    if (args[0] === 'receive') lastReceive = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    return {
      code: r.status,
      out: r.stdout ?? '',
      error: r.stderr ?? '',
      all: `${r.stdout ?? ''}${r.stderr ?? ''}`,
    };
  };
  /** FIXCAP-EARLY-1: the detached child the stop hook starts when a reviewer of task A ends, run here and waited for. */
  const reviewerStopped = () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'hook-time.mjs'), '--ask-cap', 'A'], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
    return `${r.stdout ?? ''}${r.stderr ?? ''}`;
  };
  /** The real SubagentStop hook for a reviewer (after `reviewer`), and the log of the child it started once that has ended. */
  const reviewerStopEvent = async (agent: string, type: string) => {
    const payload = { hook_event_name: 'SubagentStop', session_id: 'sess-1', cwd: folder, agent_id: agent, agent_type: `ravenseat:${type}`, agent_transcript_path: path.join(transcripts, 'sess-1', 'subagents', `agent-${agent}.jsonl`) };
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'hook-time.mjs')], { encoding: 'utf8', env, cwd: folder, windowsHide: true, input: JSON.stringify(payload) });
    const runs = path.join(folder, 'runs');
    const text = () => (fs.existsSync(runs) ? fs.readdirSync(runs).filter((f) => f.startsWith('cap-check-A-')).map((f) => fs.readFileSync(path.join(runs, f), 'utf8')).join('') : '');
    for (let i = 0; i < 300 && !text().includes('\n'); i += 1) await new Promise((done) => setTimeout(done, 100));
    return text() || `no child log; the hook said: ${r.stdout ?? ''}${r.stderr ?? ''}`;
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
  /** The prompt receive wrote for a reviewer type in the task's review package ('' when there is none). */
  const promptOf = (type: string) => {
    const pkg = queue().tasks.find((x) => x.id === 'A')?.review_package;
    const f = pkg ? path.join(String(pkg), `reviewer-${type}.md`) : '';
    return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  };
  /**
   * The message the last receive's dispatch line gives a reviewer type ('' when none): a pointer to the prompt file, as
   * the orchestrator starts reviewers in practice (REVIEW-SHA-1 fix round 1). The prompt's content is NOT in it.
   */
  const dispatchOf = (type: string) =>
    lastReceive.match(new RegExp(`subagent_type=(?:ravenseat:)?${type} [^\\r\\n]*?· message: ([^\\r\\n]+)`))?.[1].trim() ?? '';
  /**
   * A reviewer that answered: its done row in the time log and its transcript with the mission and the answer. The
   * mission is the dispatch message of the last receive (a pointer message with the review binding, REVIEW-SHA-1), so
   * a report binds only the way a real dispatch does; the prompt file's content is never pasted by this double.
   */
  const reviewer = (agent: string, type: string, answer: string, time: string, mission: string = dispatchOf(type)) => {
    fs.appendFileSync(
      timeLog,
      `${JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: agent, agent_type: type, tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' })}\n`,
    );
    const dir = path.join(transcripts, 'sess-1', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const user = { type: 'user', message: { content: mission } };
    const row = {
      type: 'assistant',
      message: { content: [{ type: 'text', text: answer }] },
    };
    fs.writeFileSync(path.join(dir, `agent-${agent}.jsonl`), `${JSON.stringify(user)}\n${JSON.stringify(row)}\n`);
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
    reviewerStopped,
    reviewerStopEvent,
    find,
    report,
    reviewer,
    promptOf,
    dispatchOf,
    findingRows,
    setConfig,
  };
}
type Project = ReturnType<typeof project>;

const after = (iso: string | undefined, min: number) => new Date(Date.parse(iso ?? '') + min * 60_000).toISOString();

/**
 * TEST-CONSOL-1: puts copies of the item `from` on task A in queue.json, open again, one per key in `keys` (with
 * `extra` fields), for a lifecycle step that needs open items after the steps before closed theirs.
 */
function reopenAs(p: Project, from: string, keys: string[], extra: Record<string, unknown> = {}) {
  const file = path.join(p.folder, 'queue.json');
  const q = JSON.parse(fs.readFileSync(file, 'utf8'));
  const a = q.tasks.find((t: Task) => t.id === 'A');
  const src = a.review_items.find((x: Item) => x.key === from);
  for (const key of keys) {
    const copy = { ...src, ...extra, key, code: key.split(':')[1], status: 'open', disposition: null };
    delete copy.closed;
    delete copy.by;
    a.review_items.push(copy);
  }
  fs.writeFileSync(file, JSON.stringify(q));
}

/** TEST-CONSOL-1: the start of every lifecycle scenario: a project, task A received, and one reviewer answer. */
function reviewed(config: object = {}, answer = REVIEW) {
  const p = project(config);
  p.report(`${RES}\n\n# Report A\n`);
  const rec = p.run(['receive', 'A']);
  expect(rec.code, rec.all).toBe(0);
  p.reviewer('rev1', 'reviewer', answer, after(p.find().review_at, 1));
  return p;
}

const REVIEW = [
  'FINDINGS H=0 M=1 L=2',
  'FINDING M1 M mechanical unchecked-error @ lib/A.ts:1 | the value is exported without a check',
  'FINDING L1 L defer time-zone @ lib/A.ts:1 | the day boundary uses local time',
  'FINDING L2 L before-merge - @ - | the new setting is missing from the docs table',
].join('\n');

// SEC-EASE-2 (owner 17.12): a missing FINDINGS report and open M/L review items warn by default; only an open HIGH stops.
// review.missingStop true and reviewItems.stopAll true restore the old stops, which the stop tests below set.
const OLD_STOPS = { review: { missingStop: true }, reviewItems: { stopAll: true } };

describe('the merge gate and the review items', () => {
  it('the defaults: a missing review and open M/L items merge with a WARNING line each, and the task ends done', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const m0 = p.run(['merge', 'A', '--without-fill']);
    expect(m0.code, m0.all).toBe(0);
    expect(m0.all).toMatch(/WARNING review: no FINDINGS report after the last receive from reviewer/);
    expect(m0.all).not.toMatch(/unreviewed-overridden/);
    expect(p.find().status).toBe('done');
    const q = reviewed();
    const m1 = q.run(['merge', 'A', '--without-fill']);
    expect(m1.code, m1.all).toBe(0);
    expect(m1.all).toMatch(/WARNING review items: A has 3 open review item\(s\) with no high finding/);
    expect(q.find().status).toBe('done');
    expect((q.find().review_items ?? []).filter((x) => x.status === 'open')).toHaveLength(3);
  });

  it('the defaults: an open HIGH in the newest review still stops the merge, and the base does not move', () => {
    const p = reviewed({}, 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check');
    const tip = p.g(['rev-parse', 'develop']);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/HIGH finding\(s\) in the newest review: reviewer H=1/);
    expect(m.all).not.toMatch(/WARNING review/);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find().status).toBe('review');
  });

  it('REVIEW-GATE-GRANT-1: a HIGH in a report with no binding, or for another commit, is named and does not stop merge or its set done', () => {
    const p = reviewed({}, 'FINDINGS H=0 M=0 L=0');
    const high = (line: number) => `FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:${line} | no check`;
    p.reviewer('rev2', 'reviewer', high(1), after(p.find().review_at, 2), 'Look at track A once more.');
    p.reviewer('rev3', 'reviewer', high(2), after(p.find().review_at, 3), p.dispatchOf('reviewer').replace(/commit [0-9a-f]{40}/, `commit ${'b'.repeat(40)}`));
    // reviewer#2:L1: the NOTE is on stderr, so --json stays JSON.
    const j = p.run(['review-item', 'A', '--json']);
    expect(j.error).toMatch(/NOTE review items: A: /);
    expect(() => JSON.parse(j.out), j.out).not.toThrow();
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/NOTE review items: A: .*reviewer#1:H1 \(with no review binding\), reviewer#1:r2-H1 \(for commit bbbbbbbbbbbb, review round 1\)/);
    expect(p.find().status).toBe('done');
    expect((p.find().review_items ?? []).map((x) => [x.key, x.status])).toEqual([['reviewer#1:H1', 'open'], ['reviewer#1:r2-H1', 'open']]);
  });

  it('stops without the chosen review and on H>0, then records items, refuses done, closes each, and done passes', () => {
    const p = project(OLD_STOPS);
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
    expect(m2.all).toContain('review-item A <item> --commit <sha>');
    expect(m2.all).toContain('review-item A --defer-all-L');
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find().status).toBe('review');
    const mergeLog = fs.readFileSync(path.join(p.folder, 'scratch', 'merge-A.log'), 'utf8');
    expect(mergeLog).toContain('review-item A <item> --commit <sha>');
    const keys = (p.find().review_items ?? []).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['reviewer#1:H1', 'reviewer#1:M1', 'reviewer#1:L1', 'reviewer#1:L2']));
    // The fix is a commit on the track branch, not yet on the base: it closes the item before merge.
    const fixSha = p.g(['rev-parse', 'queue/A']);

    // (4) The mechanical one cannot go to a task without a note; a rejection needs a sentence.
    expect(p.run(['review-item', 'A', 'reviewer#1:M1', '--task', 'A']).all).toMatch(/mechanical.*--commit or --reject/);
    expect(p.run(['review-item', 'A', 'reviewer#1:L2', '--reject', 'false-positive']).all).toMatch(/--note/);
    // A track worktree cannot close one.
    expect(p.run(['review-item', 'A', 'reviewer#1:L2', '--reject', 'wont-fix', '--note', 'x'], p.worktree).all).toMatch(
      /track worktree/,
    );

    const c1 = p.run(['review-item', 'A', 'reviewer#1:M1', '--commit', fixSha, '--fixed-elsewhere', 'the track commit fixes it, its message names no key']);
    expect(c1.code, c1.all).toBe(0);
    const c0 = p.run(['review-item', 'A', 'reviewer#1:H1', '--commit', fixSha, '--fixed-elsewhere', 'the track commit fixes it, its message names no key']);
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

  it('review.missingStop true: --allow-unreviewed merges past a missing review and logs it', () => {
    const p = project({ review: { missingStop: true } });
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

  it('PARTIAL-KEEP-1: a report without a RESULT after a PARTIAL keeps the PARTIAL and its merge stop', () => {
    const p = project({ review: { requireFindings: false } });
    p.report(`${RES.replace('status=DONE', 'status=PARTIAL')}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    expect(p.find()).toMatchObject({ delivered_partial: true, result: { status: 'PARTIAL' } });
    // The next report has no RESULT line: receive says so and leaves the earlier state as it was.
    p.report('# Report A\n\nNo result line here.\n');
    const again = p.run(['receive', 'A']);
    expect(again.code, again.all).toBe(0);
    expect(again.all).toMatch(/no RESULT line/);
    expect(p.find()).toMatchObject({ delivered_partial: true, result: { status: 'PARTIAL' } });
    // So merge still treats it as PARTIAL (here partial-auto, merge.autoAgreed on by default): only the finished part
    // merges, and the rest becomes its own task. Without the fix it merged as a whole delivery.
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/A was delivered PARTIAL: merged, but it stays in review/);
    expect(m.all).toMatch(/SPLIT A: merged part done; rest is A-REST/);
  });

  // REVIEW-SHA-1 (LOG-1, LOG-12): acceptance 1, 2 and 3 through the real commands.
  it('a commit after the review stops solo and batch merge as stale; receive again reviews only the new commit; the old round never counts', () => {
    // The test identity allowed, so the batch plan gets past its identity check to the review gate.
    const p = project({ identity: { allow: ['queue-test@example.invalid'] } });
    p.g(['config', 'user.name', 'queue-test']);
    p.g(['config', 'user.email', 'queue-test@example.invalid']);
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const first = p.find();
    const shaA = String(first.review_sha);
    const binding = (sha: string, round: number) => `Review binding: commit ${sha}, review round ${round}`;
    const pkgPrompt = () => fs.readFileSync(path.join(String(p.find().review_package), 'reviewer-reviewer.md'), 'utf8');
    expect(pkgPrompt()).toContain(binding(shaA, 1));
    // Fix round 1 (H1): the dispatch line is a pointer message that carries the binding itself; the reviewer double
    // starts from that message alone, never from the pasted prompt.
    expect(p.dispatchOf('reviewer')).toMatch(/^Your review task is in .*rev-A[\\/]reviewer-reviewer\.md: read it first/);
    expect(p.dispatchOf('reviewer')).toContain(binding(shaA, 1));
    // The old pointer message, without the binding, does not count: a report binds only through its first message.
    p.reviewer('rev0', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(first.review_at, 1), `Your task is in ${path.join(String(first.review_package), 'reviewer-reviewer.md')}: read it first`);
    expect(p.run(['merge', 'A', '--without-fill']).all).toMatch(/no FINDINGS report after the last receive from reviewer/);
    // Round 1's reviewer answers for A (its done row a minute after the receive: later than the next receive below).
    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(first.review_at, 1));
    // A commit after the review.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    p.g(['commit', '-q', '-am', 'fix: after the review'], p.worktree);
    const shaB = p.g(['rev-parse', 'queue/A']);
    const base = p.g(['rev-parse', 'develop']);
    // (1) Solo and batch merge both stop: the review covered A, the branch is at B.
    const solo = p.run(['merge', 'A', '--without-fill']);
    expect(solo.code).not.toBe(0);
    expect(solo.all).toMatch(/review stale, receive again: the review covered [0-9a-f]{12} and the branch is at [0-9a-f]{12}/);
    expect(p.g(['rev-parse', 'develop'])).toBe(base);
    const batch = p.run(['merge', '--batch', '--plan', 'A']);
    expect(batch.all).toMatch(/SOLO A: review stale, receive again/);
    // (3) Receive again: the review of A is done, so the package holds only the commit after it, bound to B.
    const again = p.run(['receive', 'A']);
    expect(again.code, again.all).toBe(0);
    expect(again.all).toMatch(/Delta review of the commits after the last \(done\) review/);
    const patch = fs.readFileSync(path.join(String(p.find().review_package), 'diff.patch'), 'utf8');
    expect(patch).toContain('+export const a = 2;');
    expect(patch).not.toContain('new file mode');
    expect(p.find().review_sha).toBe(shaB);
    expect(pkgPrompt()).toContain(binding(shaB, 1));
    // (2) rev1 ended after this receive, and a second client of round 1 answers now: neither counts for B.
    p.reviewer('rev1-late', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 1), `Review the package.\n${binding(shaA, 1)}`);
    const waiting = p.run(['merge', 'A', '--without-fill']);
    expect(waiting.code).not.toBe(0);
    expect(waiting.all).toMatch(/no FINDINGS report after the last receive from reviewer.*only a report for commit [0-9a-f]{12}, review round 1 counts/);
    expect(p.g(['rev-parse', 'develop'])).toBe(base);
    // Round 2's own reviewer answers, started with the new dispatch message: the merge goes through.
    expect(p.dispatchOf('reviewer')).toContain(binding(shaB, 1));
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 2));
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  }, 180_000);

  // REVIEW-DELTA-1: the reviewers read the whole track again at every PARTIAL delivery.
  // e2e-ok: only the real receive reads the reports from a noted round alone and writes previous-findings.md
  it('a second PARTIAL delivery after a done review holds only the new commit, with the open finding', () => {
    const p = project();
    p.report(`${RES.replace('status=DONE', 'status=PARTIAL')}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const pkg = (file: string) => fs.readFileSync(path.join(String(p.find().review_package), file), 'utf8');
    expect(pkg('diff.patch')).toContain('new file mode');
    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round other @ lib/A.ts:1 | the name is unclear', after(new Date().toISOString(), 1));
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    p.g(['commit', '-q', '-am', 'feat: more of it'], p.worktree);
    const again = p.run(['receive', 'A']);
    expect(again.code, again.all).toBe(0);
    expect(again.all).toMatch(/Delta review of the commits after the last \(done\) review.* and the previous findings/);
    expect(pkg('diff.patch')).toContain('+export const a = 2;');
    expect(pkg('diff.patch')).not.toContain('new file mode');
    expect(pkg('previous-findings.md')).toMatch(/reviewer#1:M1 M .*lib\/A\.ts:1: the name is unclear/);
    expect(pkg('reviewer-reviewer.md')).toContain('previous-findings.md lists 1 open finding');
  }, 120_000);

  it('a pasted prompt binds as well: the prompt file content as the first message counts', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 1), p.promptOf('reviewer'));
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  });

  // e2e-ok: the message the real receive writes for a named step and the merge that reads the step from it must fit together
  it('TYPE-REVIEW-NAME-1: one role twice: receive starts both, and the merge waits for the second one too', () => {
    const p = project({ review: { missingStop: true }, taskTypes: { site: { base: 'D', reviews: [{ role: 'reviewer' }, { role: 'reviewer', name: 'second-look', model: 'sonnet' }] } } });
    const file = path.join(p.folder, 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: Task[] };
    fs.writeFileSync(file, JSON.stringify({ ...queue, tasks: queue.tasks.map((t) => ({ ...t, type: 'site' })) }));
    p.report(`${RES}\n\n# Report A\n`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.all).toBe(0);
    expect(p.find().review_reviewers).toEqual(['reviewer', 'second-look']);
    const second = r.all.match(/· message: (Your review task is in [^\r\n]*reviewer-second-look\.md[^\r\n]*)/)?.[1] ?? '';
    expect(second).toContain('step second-look as reviewer');
    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 1));
    const stopped = p.run(['merge', 'A', '--without-fill']);
    expect(stopped.code, stopped.all).not.toBe(0);
    expect(stopped.all).toContain('second-look');
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 2), second);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  });

  // REVIEW-SHA-1 fix round 1 (M1): bonus 2 / B4b.
  it('a receive that picks no reviewer clears the old chosen reviewers, keeps review_sha, and the merge is not stale', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const shaA = String(p.find().review_sha);
    expect(p.find().review_reviewers).toEqual(['reviewer']);
    // A commit after the review, then the class has no reviewer any more.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 3;\n');
    p.g(['commit', '-q', '-am', 'fix: after the review'], p.worktree);
    p.setConfig({ reviewers: { K: [], U: [], D: [], 'D+': ['reviewer', 'reviewer-security'] } });
    const again = p.run(['receive', 'A']);
    expect(again.code, again.all).toBe(0);
    expect(again.all).toMatch(/Class D: no review/);
    expect(p.find().review_reviewers).toBeUndefined();
    expect(p.find().review_sha).toBe(shaA);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.all).not.toMatch(/review stale/);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  });
});

// TEST-CONSOL-1 scenario 1: one review (M1, L1, L2), closed before any merge without a commit: listed (#44), a
// rejection and the deferrable LOW into a new rest task (#44), the mechanical one fixed outside git (#72), and a second
// track's LOWs into the same open rest task (#48).
describe('items before the merge, closed without a commit (IN-10 #44, FB-1 #72, IN-10b #48)', () => {
  let p: Project;
  beforeAll(() => {
    p = reviewed();
  });

  it('review-item reads the reviewers in, so items can be listed and closed before merge, and reading twice adds nothing', () => {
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
    expect(d.all).toMatch(/placed in A-RV1 \(new review-rest task\)/);
    // IN-10b #48: the new rest task owns the file of its item.
    expect(p.find('A-RV1').owned_files).toEqual(['lib/A.ts']);
    expect(p.find().review_items?.filter((x) => x.status === 'open').map((x) => x.key)).toEqual(['reviewer#1:M1']);
    // Nothing of this touched git.
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
  });

  it('--done "<what>" closes the item as fixed without a commit, with who and what in the item and the finding log (FB-1 #72)', () => {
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

  it('items from a second track add their files to the open rest task; a file another active task owns is named, not added (IN-10b #48)', () => {
    const restId = 'A-RV1';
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

  it('a rest task parked between the pick and the edit gives a "Not closed" line, no stack trace, and the finding stays open', () => {
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const finding = { key: 'reviewer#1:L1', code: 'L1', severity: 'L', mark: 'defer', class: 'other', file: 'lib/E.ts', line: 7, text: 'a low of its own', status: 'open', disposition: null, reviewer: 'reviewer', round: 1 };
    q.tasks.push({ ...q.tasks[0], id: 'E', branch: 'queue/E', status: 'review', owned_files: ['lib/E.ts'], review_items: [finding] });
    fs.writeFileSync(file, JSON.stringify(q));
    const before = p.find('A-RV1');
    // Another command parks it right before this one takes the queue lock: the pick is made, the edit is not.
    const preload = path.join(p.folder, 'park-at-lock.cjs');
    fs.writeFileSync(
      preload,
      [
        "const fs = require('node:fs');",
        'const { mkdirSync } = fs;',
        'let done = false;',
        'Error.stackTraceLimit = 50;',
        'fs.mkdirSync = (dir, ...rest) => {',
        "  if (!done && String(dir).endsWith('.lockState') && new Error().stack.includes('toBatch')) {",
        '    done = true;',
        `    const file = ${JSON.stringify(file)};`,
        "    const q = JSON.parse(fs.readFileSync(file, 'utf8'));",
        "    q.tasks.find((t) => t.id === 'A-RV1').parked = { from: '2026-12-01T00:00:00.000Z', reason: 'later' };",
        '    fs.writeFileSync(file, JSON.stringify(q));',
        '  }',
        '  return mkdirSync(dir, ...rest);',
        '};',
        '',
      ].join('\n'),
    );
    const r = p.run(['review-item', 'E', '--defer-all-L'], p.folder, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim() });
    expect(r.code, r.all).toBe(1);
    expect(r.error).toContain('Not closed: could not add to A-RV1 (it is parked). The findings stay open on E; run the step again.');
    expect(r.error).not.toMatch(/^\s+at /m);
    expect((p.find('E').review_items as { status: string }[]).map((x) => x.status)).toEqual(['open']);
    expect(p.find('A-RV1')).toEqual({ ...before, parked: { from: '2026-12-01T00:00:00.000Z', reason: 'later' } });
  });
});

// REST-PROPOSED-1 (owner 22.12): a rest task the queue makes by itself starts as proposed, so the owner sees it first.
// GRANT-AUTO-3 (owner 22.12): one with only LOWs from agreed work starts approved (waiting); a MEDIUM or a finding with no
// severity still starts as proposed, and never goes into the one that started approved.
// One project, in order: a failed add, a LOW, a MEDIUM, a later finding, the approval, a finding after it.
describe('a new review-rest task: LOWs of agreed work start approved, the rest as proposed (REST-PROPOSED-1, GRANT-AUTO-3)', () => {
  it('a finding without a severity, or merge.autoAgreed off, starts it as proposed', () => {
    const p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:X1'], { severity: null });
    const none = p.run(['review-item', 'A', 'reviewer#1:X1', '--batch']);
    expect(none.code, none.all).toBe(0);
    expect(p.find('A-RV1')).toMatchObject({ status: 'proposed', labels: ['review-rest'] });

    const off = reviewed({ merge: { autoAgreed: false } });
    const low = off.run(['review-item', 'A', '--defer-all-L']);
    expect(low.code, low.all).toBe(0);
    expect(off.find('A-RV1')).toMatchObject({ status: 'proposed' });
  });

  it('a LOW starts it as waiting, a MEDIUM as proposed; only an approval makes that one waiting; a failed add leaves the finding open', () => {
    const p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
    const file = path.join(p.folder, 'queue.json');
    const change = (f: (q: { projects?: object; tasks: Task[] }) => void) => {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      f(q);
      fs.writeFileSync(file, JSON.stringify(q));
    };
    const rests = () => (JSON.parse(fs.readFileSync(file, 'utf8')).tasks as Task[]).filter((t) => /-RV\d+$/.test(t.id));
    const low = (key: string) => p.find().review_items?.find((x) => x.key === key);

    // The add refuses (a project the register does not have): the finding stays open, no rest task.
    change((q) => {
      q.projects = { known: { name: 'Known' } };
      q.tasks[0].project = 'unknown-project';
    });
    const failed = p.run(['review-item', 'A', '--defer-all-L']);
    expect(failed.code).not.toBe(0);
    expect(failed.all).toMatch(/Not closed: the batch task .* could not be added/);
    expect(low('reviewer#1:L1')).toMatchObject({ status: 'open', disposition: null });
    expect(rests()).toEqual([]);
    change((q) => {
      delete q.projects;
      delete q.tasks[0].project;
    });

    const made = p.run(['review-item', 'A', '--defer-all-L']);
    expect(made.code, made.all).toBe(0);
    expect(rests()).toMatchObject([{ id: 'A-RV1', status: 'waiting', batched: true, labels: ['review-rest'] }]);
    expect(rests()[0].approved).toBeUndefined();

    // A LOW with a file the grant rules still ask for goes into a proposed one too, and the line says which file.
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L8', 'reviewer#1:L9'], { file: '.github/workflows/ci.yml', text: 'a low on the CI file' });
    const ci = p.run(['review-item', 'A', 'reviewer#1:L8', '--batch']);
    expect(ci.code, ci.all).toBe(0);
    expect(ci.all).toMatch(/A-RV2 is proposed and waits for your yes: the grant rules do not give it \.github\/workflows\/ci\.yml \(.+\)/);
    expect(rests()).toMatchObject([{ id: 'A-RV1', status: 'waiting' }, { id: 'A-RV2', status: 'proposed' }]);
    // Not into a rest task the owner approved before the finding was there either.
    expect(p.run(['approve', 'A-RV2']).code).toBe(0);
    expect(p.run(['review-item', 'A', 'reviewer#1:L9', '--batch']).all).toMatch(/A-RV3 is proposed/);
    expect(rests().map((t) => t.status)).toEqual(['waiting', 'waiting', 'proposed']);
    change((q) => {
      q.tasks = q.tasks.filter((t) => !['A-RV2', 'A-RV3'].includes(t.id));
    });

    // A MEDIUM never goes into the one that started approved: a proposed one is made for it.
    const batch = (key: string, extra: Record<string, unknown>) => {
      reopenAs(p, 'reviewer#1:L1', [key], extra);
      const r = p.run(['review-item', 'A', key, '--batch']);
      expect(r.code, r.all).toBe(0);
    };
    batch('reviewer#1:M7', { severity: 'M', text: 'a later medium' });
    expect(rests()).toMatchObject([{ id: 'A-RV1', status: 'waiting' }, { id: 'A-RV2', status: 'proposed', batched: true, labels: ['review-rest'] }]);
    expect(String(rests()[0].mission)).not.toContain('a later medium');

    // The next MEDIUM goes into the proposed one, which stays proposed.
    batch('reviewer#1:M8', { severity: 'M', text: 'one more medium' });
    expect(rests()).toMatchObject([{ id: 'A-RV1', status: 'waiting' }, { id: 'A-RV2', status: 'proposed' }]);
    expect(String(rests()[1].mission)).toContain('one more medium');

    // The approval makes it waiting, and a finding after that leaves it waiting.
    expect(p.run(['approve', 'A-RV2']).code).toBe(0);
    batch('reviewer#1:M9', { severity: 'M', text: 'the last medium' });
    expect(rests()).toMatchObject([{ id: 'A-RV1', status: 'waiting' }, { id: 'A-RV2', status: 'waiting' }]);
    expect(String(rests()[1].mission)).toContain('the last medium');
  });
});

// GRANT-AUTO-3 (owner 22.12): a file granted without the owner because a reviewer checks it (review-grant) is listed at
// receive and starts reviewer-security, also for a class that has no such reviewer.
describe('receive starts reviewer-security on a review-grant (GRANT-AUTO-3)', () => {
  it('the grant is listed, and the reviewer, its prompt and the package name the file; a task without one gets no such reviewer', () => {
    const p = project({ protectedPaths: ['plugin/'] });
    const none = project({ protectedPaths: ['plugin/'] });
    const file = 'plugin/hooks/hook-rows.mjs';
    fs.mkdirSync(path.join(p.worktree, 'plugin', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(p.worktree, file), 'export const rows = 1;\n');
    p.g(['add', file], p.worktree);
    p.g(['commit', '-qm', 'feat: rows'], p.worktree);
    for (const x of [p, none]) x.report(`${RES}\n\n# Report A\n`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/AUTO-GRANT: A changes 1 protected path\(s\).*plugin\/hooks\/hook-rows\.mjs/);
    expect(r.all).toMatch(/reviewer-security\b.*files granted without the owner \(review-grant\): plugin\/hooks\/hook-rows\.mjs/);
    expect(p.dispatchOf('reviewer-security')).not.toBe('');
    expect(p.promptOf('reviewer-security')).toContain(file);
    expect(fs.readFileSync(path.join(String(p.find().review_package), '00-package.md'), 'utf8')).toMatch(/## Files granted without the owner\s+[^#]*hook-rows\.mjs/);
    const plain = none.run(['receive', 'A']);
    expect(plain.code, plain.all).toBe(0);
    expect(none.dispatchOf('reviewer-security')).toBe('');
    expect(none.promptOf('reviewer-security')).toBe('');
  });

  it('a list with reviewer-security keeps one entry with the reason added; grants that cannot be read start it on the whole diff', async () => {
    const { reviewGrantReviewer } = await import('../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const there = [{ type: 'reviewer-security', reasons: ['class S'] }];
    expect(reviewGrantReviewer(there, () => [{ path: 'a.mjs', reason: 'review-grant: a hook' }])).toContain('a.mjs');
    expect(there).toEqual([{ type: 'reviewer-security', reasons: ['class S', 'files granted without the owner (review-grant): a.mjs'] }]);
    const broken: { type: string; reasons?: string[] }[] = [{ type: 'reviewer', reasons: [] }];
    const brief = reviewGrantReviewer(broken, () => {
      throw new Error('unreadable');
    });
    expect(brief).toMatch(/whole diff/);
    expect(broken[1]).toMatchObject({ type: 'reviewer-security', raised: true, reasons: [expect.stringContaining('could not be read')] });
    const none: { type: string }[] = [];
    expect(reviewGrantReviewer(none, () => [])).toBeNull();
    expect(none).toEqual([]);
  });
});

// TOKEN-13 (review rest cicd-RV10): the open-item list prints one row per item and the close syntax once; the --map
// hint only when two or more items fit.
describe('--batch with an archived rest task (REVIEWITEM-ARCHIVE-1)', () => {
  it('never picks the archived rest task id: the new rest task gets the next free one', () => {
    const p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
    // A-RV1 was done and archived: queue.json keeps only its id in archived.
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.archived = { 'A-RV1': 'done' };
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['review-item', 'A', 'reviewer#1:L1', '--batch']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A-RV2/);
    expect(r.all).not.toMatch(/A-RV1/);
    expect(p.find('A-RV2')).toMatchObject({ labels: ['review-rest'] });
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')?.disposition).toEqual({ kind: 'batch', ref: 'A-RV2' });
  });

  // DEFER-PATH-RESOLVE-1 (FR-135): a finding that names a bare file (routes.ts) made add refuse the whole rest task.
  it('a finding with a bare file name lands in the new rest task with its full repo path', () => {
    const p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const item = q.tasks.find((t: { id: string }) => t.id === 'A').review_items.find((x: { key: string }) => x.key === 'reviewer#1:L1');
    item.file = 'routes.ts';
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['review-item', 'A', 'reviewer#1:L1', '--batch']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('routes.ts is src/routes.ts');
    expect(p.find('A-RV1').owned_files).toEqual(['src/routes.ts']);
  });
});

describe('the open-item list: one row per item, the close syntax once, --map at two or more (TOKEN-13)', () => {
  const FIVE = [
    'FINDINGS H=0 M=1 L=4',
    'FINDING M1 M mechanical unchecked-error @ lib/A.ts:1 | the value is exported without a check',
    'FINDING L1 L defer time-zone @ lib/A.ts:1 | the day boundary uses local time',
    'FINDING L2 L before-merge - @ - | the new setting is missing from the docs table',
    'FINDING L3 L defer naming @ lib/A.ts:2 | the helper name says less than it does',
    'FINDING L4 L defer docs @ lib/A.ts:3 | the comment names the old flag',
  ].join('\n');
  const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

  it('5 open items print the syntax once with the --map hint; 1 open item prints it without', () => {
    const p = reviewed({}, FIVE);
    const l = p.run(['review-item', 'A']);
    expect(l.code, l.all).toBe(0);
    expect(l.out).toMatch(/A: 5 open of 5 review item/);
    // One row per open item under the allowed kinds.
    const rows = l.out.split('Allowed per open item:')[1]?.split('Close one item')[0] ?? '';
    for (const k of ['M1', 'L1', 'L2', 'L3', 'L4']) expect(count(rows, new RegExp(`^  reviewer#1:${k}: `, 'gm'))).toBe(1);
    // The close syntax once, not once per item.
    expect(count(l.out, /^Close one item/gm)).toBe(1);
    for (const kind of ['fixed', 'task', 'batch', 'rejected']) expect(count(l.out, new RegExp(`^  ${kind}: `, 'gm'))).toBe(1);
    expect(count(l.out, /^ {2}close reviewer#1:/gm)).toBe(0);
    expect(count(l.out, /--map "<item>=/g)).toBe(1);
    expect(l.out).toMatch(/all or nothing; 5 items fit/);
    // Four closed: one item left, so the bulk forms are not offered.
    for (const k of ['L1', 'L2', 'L3', 'L4']) {
      const c = p.run(['review-item', 'A', k, '--reject', 'false-positive', '--note', 'covered elsewhere']);
      expect(c.code, c.all).toBe(0);
    }
    const one = p.run(['review-item', 'A']);
    expect(one.code, one.all).toBe(0);
    expect(one.out).toMatch(/A: 1 open of 5 review item/);
    expect(count(one.out, /^Close one item/gm)).toBe(1);
    expect(one.out).not.toMatch(/--map|Several at once/);
  });
});

// TEST-CONSOL-1 scenario 2: one review (M1, L1, L2) closed with commits: a whole round (#1), then copies open again for a
// fix in another file (#2: M2, L3) and for one map call (#3: M3, L4, L5, L6).
describe('items closed with commits: a round, a fix in another file, a map (IN-10c #1, #2, #3)', () => {
  let p: Project;
  beforeAll(() => {
    p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
  });

  it('--round <n> --commit <sha> closes every open item of the round it can, one line each, and names the rest (IN-10c #1)', () => {
    // A commit that changes another file: only the item without a file closes; the two on lib/A.ts are named.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 1;\n');
    p.g(['add', '--', 'lib/other.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'chore: other, reviewer#1:L2'], p.worktree);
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
    p.g(['commit', '-q', '--amend', '-m', 'fix: A (reviewer#1:M1, reviewer#1:L1)'], p.worktree);
    const r2 = p.run(['review-item', 'A', '--round', '1', '--commit', p.g(['rev-parse', 'queue/A'])]);
    expect(r2.code, r2.all).toBe(0);
    expect(r2.all).toMatch(/A reviewer#1:M1 closed: fixed/);
    expect(r2.all).toMatch(/A reviewer#1:L1 closed: fixed/);
    expect(r2.all).toMatch(/no open review items/);
    expect(p.findingRows().map((r) => r.item)).toEqual(['reviewer#1:L2', 'reviewer#1:M1', 'reviewer#1:L1']);
    // A round with nothing open, and a round that is not a number, are said.
    expect(p.run(['review-item', 'A', '--round', '1', '--commit', fix]).all).toMatch(/no open review items in round 1/);
    expect(p.run(['review-item', 'A', '--round', 'x', '--commit', fix]).code).not.toBe(0);
  });

  it('--commit refuses without evidence, accepts the key in the message and --fixed-elsewhere, and logs them as fixed (IN-10c #2)', () => {
    // M2 and L3: copies of M1 and L1 (lib/A.ts:1), open again.
    reopenAs(p, 'reviewer#1:M1', ['reviewer#1:M2']);
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L3']);
    expect(p.run(['review-item', 'A']).code).toBe(0);
    const rowsBefore = p.findingRows().length;
    // A commit on the track branch that changes another file and names no finding.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 3;\n');
    p.g(['add', '--', 'lib/other.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix: check in the caller'], p.worktree);
    const other = p.g(['rev-parse', 'queue/A']);
    const refused = p.run(['review-item', 'A', 'reviewer#1:M2', '--commit', other]);
    expect(refused.code).not.toBe(0);
    expect(refused.all).toMatch(/does not change lib\/A\.ts.*--fixed-elsewhere/);
    const ok = p.run(['review-item', 'A', 'reviewer#1:M2', '--commit', other, '--fixed-elsewhere', 'the check moved to the caller']);
    expect(ok.code, ok.all).toBe(0);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:M2')?.disposition).toMatchObject({
      kind: 'fixed',
      ref: other,
      note: 'fixed elsewhere: the check moved to the caller',
    });
    // A commit whose message names the key closes the LOW on lib/A.ts without touching it.
    fs.writeFileSync(path.join(p.worktree, 'lib', 'other.ts'), 'export const o = 4;\n');
    p.g(['commit', '-q', '-am', 'fix: reviewer#1:L3 day boundary in UTC'], p.worktree);
    const named = p.g(['rev-parse', 'queue/A']);
    const c = p.run(['review-item', 'A', 'reviewer#1:L3', '--commit', named]);
    expect(c.code, c.all).toBe(0);
    const rows = p.findingRows().slice(rowsBefore);
    expect(rows.map((r) => r.disposition?.kind)).toEqual(['fixed', 'fixed']);
    expect(rows[0].disposition.note).toBe('fixed elsewhere: the check moved to the caller');
    expect(rows[1].disposition.note).toBe('the commit message names the finding');
  });

  it('--map places each finding in a task, the batch queue or a commit, and an unknown key or task changes nothing (IN-10c #3)', () => {
    // M3 (mechanical, lib/A.ts), L4 (a deferrable LOW on lib/A.ts), L5 (one in lib/c.ts), L6 (the before-merge LOW
    // without a file): copies open again; and an unfinished task T to place one in.
    reopenAs(p, 'reviewer#1:M1', ['reviewer#1:M3']);
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L4']);
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L5'], { file: 'lib/c.ts', line: 2, text: 'a low in c' });
    reopenAs(p, 'reviewer#1:L2', ['reviewer#1:L6']);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const a = q.tasks[0];
    q.tasks.push({ ...a, id: 'T', title: 'Task T', status: 'waiting', branch: undefined, started: undefined, owned_files: ['lib/t.ts'], review_items: [] });
    fs.writeFileSync(file, JSON.stringify(q));
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(3);\n');
    p.g(['commit', '-q', '-am', 'fix: A again (reviewer#1:M3, reviewer#1:L6)'], p.worktree);
    const fix = p.g(['rev-parse', 'queue/A']);
    const rowsBefore = p.findingRows().length;
    // The registration each call makes rewrites the file in the queue's own form: compare the tasks from here on.
    expect(p.run(['review-item', 'A']).code).toBe(0);
    const tasks = () => JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).tasks);
    const before = tasks();

    // All or nothing: an unknown key, an unknown task, or a mechanical item sent to a task refuses the whole map.
    for (const bad of [
      `reviewer#1:M3=fixed:${fix},reviewer#1:Z9=batch`,
      `reviewer#1:M3=fixed:${fix},reviewer#1:L4=NOPE`,
      `reviewer#1:M3=T,reviewer#1:L4=batch`,
    ]) {
      const r = p.run(['review-item', 'A', '--map', bad]);
      expect(r.code, bad).not.toBe(0);
      expect(r.all).toMatch(/Nothing changed/);
      expect(tasks()).toBe(before);
    }
    expect(p.run(['review-item', 'A', '--map', 'reviewer#1:Z9=batch']).all).toMatch(/Z9/);
    expect(p.run(['review-item', 'A', '--map', 'reviewer#1:L4=NOPE']).all).toMatch(/no task NOPE/);

    const ok = p.run(['review-item', 'A', '--map', `reviewer#1:M3=fixed:${fix}, reviewer#1:L4=T, reviewer#1:L5=batch, reviewer#1:L6=fixed:${fix}`]);
    expect(ok.code, ok.all).toBe(0);
    const items = p.find().review_items ?? [];
    const kind = (k: string) => items.find((x) => x.key === k)?.disposition;
    expect(kind('reviewer#1:M3')).toMatchObject({ kind: 'fixed', ref: fix });
    expect(kind('reviewer#1:L6')).toMatchObject({ kind: 'fixed', ref: fix });
    expect(kind('reviewer#1:L4')).toMatchObject({ kind: 'task', ref: 'T' });
    expect(kind('reviewer#1:L5')?.kind).toBe('batch');
    expect(JSON.stringify(p.find('T').bonus)).toContain('reviewer#1:L4');
    // IN-10c #4: the bonus keeps the file and the count, for batch pack.
    expect((p.find('T').bonus as object[])[0]).toMatchObject({ files: ['lib/A.ts'], findings: 1 });
    expect(ok.all).toMatch(/no open review items/);
    expect(p.findingRows().length - rowsBefore).toBe(4);
  });

  it('FRIC-FIXED-1: the command a refused --map entry prints exits 0 when it is run as printed', () => {
    // M8 on a file the commit does not change, M9 on one it changes without naming the finding.
    reopenAs(p, 'reviewer#1:M1', ['reviewer#1:M8'], { file: 'lib/c.ts' });
    reopenAs(p, 'reviewer#1:M1', ['reviewer#1:M9']);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(9);\n');
    p.g(['commit', '-q', '-am', 'fix: no finding named'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    const refused = p.run(['review-item', 'A', '--map', `reviewer#1:M8=fixed:${sha},reviewer#1:M9=fixed:${sha.slice(0, 12)}`]);
    expect(refused.code).not.toBe(0);
    const commands = [...refused.all.matchAll(/close it alone: .*? (review-item .*)$/gm)].map((m) => m[1].trim());
    expect(commands, refused.all).toHaveLength(2);
    for (const c of commands) {
      const args = [...c.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
      const r = p.run(args);
      expect(r.code, `${c}\n${r.all}`).toBe(0);
    }
    for (const key of ['reviewer#1:M8', 'reviewer#1:M9'])
      expect(p.find().review_items?.find((x) => x.key === key)?.disposition).toMatchObject({ kind: 'fixed', ref: sha });
    // A commit no reason can make right gets no command.
    reopenAs(p, 'reviewer#1:M1', ['reviewer#1:M10']);
    const none = p.run(['review-item', 'A', '--map', 'reviewer#1:M10=fixed:abcdef12']);
    expect(none.code).not.toBe(0);
    expect(none.all).not.toContain('close it alone');
    // Nor does an item that is closed already: the command would exit non-zero.
    const shut = p.run(['review-item', 'A', '--map', `reviewer#1:M8=fixed:${sha}`]);
    expect(shut.code).not.toBe(0);
    expect(shut.all).toContain('reviewer#1:M8');
    expect(shut.all).not.toContain('close it alone');
  });
});

describe('--defer-all-L on a review-rest task (WEEKEND-REVIEW-1 D5)', () => {
  it('places the LOWs in one new rest task, whose own LOWs then stay open: never wont-fix, never a chain', () => {
    const p = reviewed();
    const file = path.join(p.folder, 'queue.json');
    const label = (labels: string[]) => {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      q.tasks.find((t: Task) => t.id === 'A').labels = labels;
      q.tasks = q.tasks.filter((t: Task) => t.id === 'A');
      fs.writeFileSync(file, JSON.stringify(q));
    };
    label(['review-rest']);
    const d = p.run(['review-item', 'A', '--defer-all-L']);
    expect(d.code, d.all).toBe(0);
    expect(d.all).toMatch(/1 deferrable LOW finding\(s\) placed in A-RV1 \(new review-rest task\)/);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')?.disposition).toMatchObject({ kind: 'batch', ref: 'A-RV1' });
    expect(p.find('A-RV1')).toMatchObject({ labels: ['review-rest', 'rest-of-rest'] });

    // The rest of a rest: no open rest task to take it, and no new one is made.
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L7']);
    label(['review-rest', 'rest-of-rest']);
    const again = p.run(['review-item', 'A', '--defer-all-L']);
    expect(again.code, again.all).toBe(0);
    expect(again.all).toMatch(/1 deferrable LOW finding\(s\) stay open: .*reviewer#1:L7/);
    expect(again.all).not.toMatch(/ placed in /);
    expect(p.run(['review-item', 'A', 'reviewer#1:L7', '--batch']).all).toMatch(/Not closed: A is a review-rest task/);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L7')).toMatchObject({ status: 'open', disposition: null });
    expect(p.find('A-RV1')).toBeUndefined();
  });
});

describe('a fix round after the review (IN-10 #45, #41)', () => {
  it('--defer-all-L skips a LOW whose line a later branch commit changed, and a green delta review closes the fixed M', () => {
    const p = reviewed();
    const reviewedSha = p.g(['rev-parse', 'queue/A']);
    expect(p.run(['review-item', 'A']).code).toBe(0);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')).toMatchObject({ sha: reviewedSha });

    // The fix round changes lib/A.ts:1 in a commit on the track branch.
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    // The resume detached the old worktree (WT-FREE-B); the new agent's prepare-track --continue re-attaches it.
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A', '-m', 'FIXES reviewer#1:M1, reviewer#1:L1'], p.worktree);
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
    // WEEKEND-REVIEW-1: the FIXES line closes nothing. The items carry the claim, stay open, and the reviewers see it.
    expect(r2.all).toMatch(/CLAIMED FIXED \(the track's word, not verified\): 2 review item\(s\) stay open/);
    for (const key of ['reviewer#1:M1', 'reviewer#1:L1'])
      expect(p.find().review_items?.find((x) => x.key === key)).toMatchObject({ status: 'open', disposition: null, claimed_fixed: { sha: fix } });
    const previous = fs.readFileSync(path.join(String(p.find().review_package), 'previous-findings.md'), 'utf8');
    expect(previous).toMatch(/not verified[\s\S]*- reviewer#1:M1: claimed fixed in /);
    // FR-157: the prompt asks for the FIXED line, and the green review closes the finding it names of a reviewer that did
    // not run in this round, never the one it does not name.
    expect(p.promptOf('reviewer')).toContain('`FIXED: <key>, <key>`');
    reopenAs(p, 'reviewer#1:M1', ['reviewer-tests#1:M1', 'reviewer-tests#1:M2'], { reviewer: 'reviewer-tests', class: 'test-weakening' });
    p.reviewer('rev2', 'reviewer', 'FIXED: reviewer-tests#1:M1\nChecked reviewer#1:L1 not fixed: still there\nFINDINGS H=0 M=0 L=0', after(p.find().review_at, 1));
    const l = p.run(['review-item', 'A']);
    expect(l.code, l.all).toBe(0);
    const tests = (code: string) => p.find().review_items?.find((x) => x.key === `reviewer-tests#1:${code}`);
    expect(tests('M1')).toMatchObject({ status: 'closed', disposition: { kind: 'fixed', ref: fix } });
    expect(tests('M2')?.status).toBe('open');
    const m1 = p.find().review_items?.find((x) => x.key === 'reviewer#1:M1');
    expect(m1?.status).toBe('closed');
    expect(m1?.disposition).toMatchObject({ kind: 'fixed', ref: fix });
    // REVIEW-CLOSE-SHORT-1: the commit names the LOW, but the review says it is not fixed, so it stays open.
    expect(p.find().review_items?.find((x) => x.key === 'reviewer#1:L1')?.status).toBe('open');
  });

  // Which names count is unit tests in lib/__tests__/fixedNames.test.ts.
  it('FRIC-FIXED-1: a round 2 report with FIXED: M1 (...). L1 (...). L2 (...) closes all three; an unclear name stays open and is printed', () => {
    const p = reviewed();
    expect(p.run(['review-item', 'A']).code).toBe(0);
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = Number(1);\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    const fix = p.g(['rev-parse', 'queue/A']);
    p.report(`${RES}\n\n# Report A, fix round\n`);
    const r2 = p.run(['receive', 'A']);
    expect(r2.code, r2.all).toBe(0);
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L9'], { line: 40, text: 'another low' });
    // CDX-FIXED-CLOSE-1: an item that could not be read, and a whole key with a flag in its note.
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:X1'], { file: null, line: null, mark: null, text: 'L1 L defer', invalid: 'too few fields' });
    reopenAs(p, 'reviewer#1:L1', ['reviewer#1:L8'], { line: 50, text: 'a third low' });
    const line = 'FIXED: M1 (lib/A.ts:1). L1 (lib/A.ts:1). L2 (docs/settings.md:4).\nFIXED: reviewer#1:X1\nFIXED: reviewer#1:L8 (leading --owner-said)';
    p.reviewer('rev2', 'reviewer', `FINDINGS H=0 M=0 L=0\n${line}\nFIXED: L9 (partly)`, after(p.find().review_at, 1));
    const l = p.run(['review-item', 'A', '--json']);
    expect(l.code, l.all).toBe(0);
    // OWNER-ASK-FIX-1: this call closes items, and says so on stderr: stdout is the JSON alone.
    expect(JSON.parse(l.out)).toMatchObject({ id: 'A' });
    expect(l.error).toContain('closed by a green delta review');
    const at = (code: string) => p.find().review_items?.find((x) => x.key === `reviewer#1:${code}`);
    for (const code of ['M1', 'L1', 'L2', 'X1', 'L8']) expect(at(code), code).toMatchObject({ status: 'closed', disposition: { kind: 'fixed', ref: fix } });
    expect(at('L9')).toMatchObject({ status: 'open', disposition: null });
    expect(l.error).toContain('reviewer lists L9 as FIXED, but it stays open');
  });
});

// reviewer-security#2:M1 (REVIEW-GATE-GRANT-1): the fix round starts on something else (a red gate) while the reviewer
// still runs, so its HIGH is on the task only when a later command reads it.
describe('a reviewer that ends after the fix round started', () => {
  const HIGH = 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check';
  /** Receive, a fix round with no report yet, the fix commit; `receive` runs round 2's receive. */
  const inFixRound = () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const message = p.dispatchOf('reviewer');
    const findings = path.join(p.folder, 'red-gate.md');
    fs.writeFileSync(findings, '# The quick gate is red\n');
    const r = p.run(['resume', 'A', '--reason', 'fix', '--findings-file', findings, '--cause', 'gate-red']);
    expect(r.code, r.all).toBe(0);
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'B.ts'), 'export const b = 1;\n');
    p.g(['add', 'lib/B.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix: the gate'], p.worktree);
    const receive = () => {
      p.report(`${RES}\n\n# Report A, fix round\n`);
      const r2 = p.run(['receive', 'A']);
      expect(r2.code, r2.all).toBe(0);
    };
    return { p, message, receive };
  };
  const stopsOnIt = (p: Project) => {
    const tip = p.g(['rev-parse', 'develop']);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).not.toBe(0);
    expect(m.all).toMatch(/reviewer#1:H1 H fix-round/);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find().review_items).toMatchObject([{ key: 'reviewer#1:H1', severity: 'H', status: 'open' }]);
  };

  it('the report lands before receive 2: the merge stops on its HIGH', () => {
    const { p, message, receive } = inFixRound();
    p.reviewer('rev1', 'reviewer', HIGH, new Date().toISOString(), message);
    receive(); // round 2, with the late report already there
    expect(fs.readFileSync(path.join(String(p.find().review_package), 'previous-findings.md'), 'utf8')).toContain('reviewer#1:H1');
    stopsOnIt(p);
  });

  it('the report lands after receive 2: a clean round 2 does not close its HIGH, and the merge stops until it is closed', () => {
    const { p, message, receive } = inFixRound();
    receive();
    p.reviewer('rev1', 'reviewer', HIGH, after(p.find().review_at, 1), message);
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 2));
    stopsOnIt(p);
    const c = p.run(['review-item', 'A', 'H1', '--reject', 'false-positive', '--note', 'the caller checks it']);
    expect(c.code, c.all).toBe(0);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(p.find().status).toBe('done');
  });

  // reviewer-tests#3:M1: only receive itself notes the first review here (no resume, merge or review-item in between).
  it('a second receive on a new commit with no fix round in between: the late HIGH of the first review still stops the merge', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    const message = p.dispatchOf('reviewer');
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'B.ts'), 'export const b = 1;\n');
    p.g(['add', 'lib/B.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'feat: one more'], p.worktree);
    p.report(`${RES}\n\n# Report A, one more commit\n`);
    const r2 = p.run(['receive', 'A']);
    expect(r2.code, r2.all).toBe(0);
    expect(p.find().review_rounds).toHaveLength(2);
    p.reviewer('rev1', 'reviewer', HIGH, after(p.find().review_at, 1), message);
    p.reviewer('rev2', 'reviewer', 'FINDINGS H=0 M=0 L=0', after(p.find().review_at, 2));
    stopsOnIt(p);
  });
});

// TEST-CONSOL-1 scenario 3: set done on the items a fix round records, with the stop switch on and then off (was two
// projects of its own in 'set done and the stop switch'). The delta close is always on since SETTINGS-CUT-B.
describe('a fix round, then set done and the stop switch', () => {
  let p: Project;
  beforeAll(() => {
    p = reviewed({ reviewItems: { stopAll: true } });
  });

  it('reviewItems.stopAll true: resume --reason fix records the items (before any merge), and set done refuses with an open item', () => {
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    expect((p.find().review_items ?? []).length).toBe(3);
    const s = p.run(['set', 'A', 'done']);
    expect(s.code).not.toBe(0);
    expect(s.all).toMatch(/NOT DONE: A has 3 open review item/);
  });

  it('reviewItems.stop false lets set done pass with the items open, and says so', () => {
    p.setConfig({ reviewItems: { stop: false } });
    const s = p.run(['set', 'A', 'done']);
    expect(s.code, s.all).toBe(0);
    expect(s.all).toMatch(/REVIEW ITEM STOP OFF/);
  });
});

// GATE-AUTO-DEFER (PL-AUTONOMY-1 step 3): the pulse's own --defer-all-L (cli/pulseCheck.mjs autoDeferStep, the
// executor of lib/autonomy.js decideDefer; the pure rules and each fail-closed reason are in lib/__tests__/
// autonomy.test.ts). Locks: autonomy.transitions off defers nothing and writes no auto-transitions.json; safe puts two
// deferrable LOWs in ONE review-rest task; a second pulse is a NOOP. Also the GATE-AUTO-RECV review gap: autoReceiveStep
// through the pulse, off writes no state for a qualifying delivery and a handled key is a NOOP.
describe('GATE-AUTO-DEFER: the pulse defers the LOWs by itself', () => {
  const TWO_L = [
    'FINDINGS H=0 M=0 L=2',
    'FINDING L1 L defer other @ lib/A.ts:1 | the day boundary uses local time',
    'FINDING L2 L defer other @ lib/A.ts:1 | the name could be clearer',
  ].join('\n');

  it('off defers nothing and writes no state; safe puts both LOWs in one batch task; the second pulse is a NOOP', () => {
    const p = reviewed({ autonomy: { transitions: 'off' } }, TWO_L);
    const state = path.join(p.folder, 'auto-transitions.json');
    const off = p.run(['pulse-check', '--include-owner']);
    expect(off.all).not.toMatch(/AUTO DEFER/);
    expect(fs.existsSync(state)).toBe(false);
    expect(p.find('A-RV1')).toBeUndefined();

    p.setConfig({ autonomy: { transitions: 'safe' } });
    const first = p.run(['pulse-check', '--include-owner']);
    expect(first.all).toMatch(/AUTO DEFER A: .*review-item A --defer-all-L/);
    const rest = p.find('A-RV1');
    expect(rest, first.all).toMatchObject({ labels: ['review-rest'] });
    expect(String(rest.mission)).toContain('reviewer#1:L1');
    expect(String(rest.mission)).toContain('reviewer#1:L2');
    const items = p.find().review_items ?? [];
    expect(items.map((x) => x.key).sort()).toEqual(['reviewer#1:L1', 'reviewer#1:L2']);
    expect(items.every((x) => x.status !== 'open')).toBe(true);
    const entries = JSON.parse(fs.readFileSync(state, 'utf8')).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'auto-defer-l', task_id: 'A', status: 'done' });

    const second = p.run(['pulse-check', '--include-owner']);
    expect(second.all).toMatch(/NOOP AUTO DEFER A: already handled/);
    expect(second.all).not.toMatch(/AUTO DEFER A: .*--defer-all-L/);
    expect(p.find('A-RV2')).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).entries).toHaveLength(1);
  });

  it('auto receive: off writes no state for a qualifying delivery; with the key handled, safe gives NOOP and starts nothing', () => {
    const p = project({ autonomy: { transitions: 'off' } });
    const tip = p.g(['rev-parse', 'refs/heads/queue/A']);
    expect(tip).toMatch(/^[0-9a-f]{40}$/);
    p.report(`RESULT status=DONE branch=queue/A head=${tip.slice(0, 12)} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`);
    const state = path.join(p.folder, 'auto-transitions.json');
    const off = p.run(['pulse-check', '--include-owner']);
    expect(off.all).toMatch(/receive A/);
    expect(off.all).not.toMatch(/AUTO RECEIVE/);
    expect(fs.existsSync(state)).toBe(false);
    const entry = { schema: 'ravenseat.transition.v1', idempotency_key: `receive:A:${tip}`, kind: 'auto-receive', task_id: 'A', head_sha: tip, status: 'started', run: 'r-1' };
    fs.writeFileSync(state, JSON.stringify({ schema: 'ravenseat.transition.v1', entries: [entry] }));
    p.setConfig({ autonomy: { transitions: 'safe' } });
    const on = p.run(['pulse-check', '--include-owner']);
    // AUTONOMY-FINISH-1: the planted run r-1 has no files, so the entry ends as lost (once, visible) and is still a NOOP.
    expect(on.all).toMatch(/NOOP AUTO RECEIVE A: already handled at head \S+ \(lost, run r-1\)/);
    expect(on.all).toMatch(/AUTO RECEIVE A: the receive run r-1 at head \S+ is gone without a result; not tried again/);
    expect(on.all).not.toMatch(/AUTO RECEIVE A: receive started/);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).entries).toEqual([{ ...entry, status: 'lost', exit: null, finished_at: expect.any(String) }]);
    const again = p.run(['pulse-check', '--include-owner']);
    expect(again.all).not.toMatch(/is gone without a result/); // final: said once, never looped
  });

  it('AUTONOMY-FINISH-1: a finished auto receive (exit 0) is completed, its reviewer lines are in the pulse, then .shown.json is written', () => {
    const p = project({ autonomy: { transitions: 'safe' } });
    const tip = p.g(['rev-parse', 'refs/heads/queue/A']);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks[0].status = 'review';
    // cicd-RV53: the delivery and the review recorded for the head the receive ran on.
    q.tasks[0].result = { ...(q.tasks[0].result ?? {}), status: 'DONE', head: tip.slice(0, 12) };
    q.tasks[0].review_sha = tip;
    fs.writeFileSync(file, JSON.stringify(q));
    const W = require('../../../plugin/scripts/orchestrator/lib/waitMode.js');
    const runs = W.runsFolder(p.folder);
    fs.mkdirSync(runs, { recursive: true });
    const id = 'receive-ab12';
    const out = ['Start these in the SAME turn:', '  subagent_type=reviewer · message: the content of review-A.md', 'Merge (after an approved review, from Bash): ravenseat merge A', ''].join('\n');
    fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify({ command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: new Date().toISOString(), hardSec: 3600 }));
    fs.writeFileSync(path.join(runs, `${id}.out`), out);
    fs.writeFileSync(path.join(runs, `${id}.err`), '');
    fs.writeFileSync(path.join(runs, `${id}.done.json`), JSON.stringify({ exit: 0 }));
    const state = path.join(p.folder, 'auto-transitions.json');
    const entry = { schema: 'ravenseat.transition.v1', idempotency_key: `receive:A:${tip}`, kind: 'auto-receive', task_id: 'A', head_sha: tip, status: 'started', run: id };
    fs.writeFileSync(state, JSON.stringify({ schema: 'ravenseat.transition.v1', entries: [entry] }));
    const first = p.run(['pulse-check', '--include-owner']);
    expect(first.all).toMatch(/AUTO RECEIVE A: received at head \S+ \(run receive-ab12\); start the reviewers:\nStart these in the SAME turn:\n {2}subagent_type=reviewer/);
    expect(first.all).not.toMatch(/RUN receive-ab12 /);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).entries[0]).toMatchObject({ status: 'completed', exit: 0 });
    expect(JSON.parse(fs.readFileSync(path.join(runs, `${id}.shown.json`), 'utf8'))).toEqual({ out: Buffer.byteLength(out), err: 0 });
    const rows = fs.readFileSync(path.join(p.folder, 'auto-transitions.log.jsonl'), 'utf8');
    expect(rows).toMatch(/"kind":"completed"/);
    const second = p.run(['pulse-check', '--include-owner']);
    expect(second.all).not.toMatch(/start the reviewers/); // final: said once
    expect(second.all).not.toMatch(/RUN receive-ab12 /);
  });
});

// PARTIAL-AGREE-1 (FR-98): receive's PARTIAL line and merge's PARTIAL check follow one rule. Receive judged the task as it
// was BEFORE its own record (the track-question block it opens was not seen), so it promised partial-auto and merge then
// stopped with "On the owner's word only: --allow-partial".
describe('PARTIAL: receive and merge follow one rule (PARTIAL-AGREE-1)', () => {
  const PARTIAL = (questions: number) => RES.replace('status=DONE', 'status=PARTIAL').replace('ownerQuestions=0', `ownerQuestions=${questions}`);
  // SEC-EASE-2: partialStop true and reviewItems.stopAll true, so the partial-auto and stop paths these lock still run.
  const config = { review: { requireFindings: false }, merge: { partialSplit: false, partialStop: true }, reviewItems: { stopAll: true } };

  it('no owner block, no open review item: receive says partial-auto and merge takes it in without --allow-partial', () => {
    const p = project(config);
    p.report(`${PARTIAL(0)}\n\n# Report A\n\n## Owner questions\nnone\n`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/merge\.autoAgreed is on: ravenseat merge A takes the finished part in as partial-auto/);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/PARTIAL-AUTO: merging the finished part of A/);
    expect(p.find()).toMatchObject({ status: 'review', delivered_partial: true });
  });

  it('an owner question from the track: receive names it and --allow-partial, and merge stops the same way', () => {
    const p = project(config);
    p.report(`${PARTIAL(1)}\n\n# Report A\n\n## Owner questions\n- Should A keep the old format?\n`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.all).toBe(0);
    expect(p.find().blocks).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'track-question' })]));
    expect(r.all).not.toMatch(/takes the finished part in as partial-auto/);
    expect(r.all).toMatch(/A delivered PARTIAL: .*waits on the owner's answer.*merge A --allow-partial/);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toContain('--allow-partial');
    expect(p.find().status).toBe('review');
  });

  it('an open review item: receive says it stops the merge first, and merge stops on it', () => {
    const p = project(config);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks[0].review_items = [
      { key: 'reviewer#1:M1', code: 'M1', status: 'open', severity: 'M', mark: 'mechanical', text: 'Fix the check.', reviewer: 'reviewer', round: 1, disposition: null },
    ];
    fs.writeFileSync(file, JSON.stringify(q));
    p.report(`${PARTIAL(0)}\n\n# Report A\n\n## Owner questions\nnone\n`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A delivered PARTIAL: .*1 open review item\(s\) stop the merge first/);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/open review item/);
  });
});

// FIX-BRIEF-FINDINGS-1 (seen 18.12): with open review items and no findings file, resume --reason fix said "Round cause:
// unclear (no findings with a severity and no red check)" and wrote a brief with only the generic fix-round text. Now
// the open H/M items go into the brief and the round's findings file, and give the cause (cli/run.mjs openFixItems).
describe('resume --reason fix with open review items and no findings file', () => {
  it('writes the open M item into the fix brief and gives review-M as the round cause, not unclear', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const item = (key: string, severity: string, line: number, text: string, status = 'open') => ({
      key,
      code: key.split(':')[1],
      status,
      severity,
      mark: 'mechanical',
      // A code kind (lib/errorRoute.js): the round goes on without an owner call.
      class: 'correctness',
      file: 'lib/A.ts',
      line,
      text,
      reviewer: 'reviewer',
      round: 1,
      disposition: null,
    });
    q.tasks[0].review_items = [
      item('reviewer-tests#1:M1', 'M', 7, 'the new branch has no test that fails without the fix'),
      item('reviewer#1:L1', 'L', 2, 'an open low one, listed after the M (FIXBRIEF-EMPTY-1)'),
      item('reviewer#1:M2', 'M', 3, 'a closed one that stays out too', 'closed'),
    ];
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/Round cause: review-M \(1 MEDIUM finding\(s\) in the open review items: reviewer-tests#1:M1, reviewer#1:L1\)/);
    expect(r.all).not.toMatch(/Round cause: unclear/);
    expect((p.find().resumed as { cause?: string }[] | undefined)?.at(-1)?.cause).toBe('review-M');
    const scratch = path.join(p.folder, 'scratch');
    const prompt = fs.readFileSync(path.join(scratch, 'prompt-A-r1.md'), 'utf8');
    expect(prompt).toContain('- reviewer-tests#1:M1 M mechanical lib/A.ts:7: the new branch has no test that fails without the fix');
    // FIXBRIEF-EMPTY-1 (FR-144): every open item is listed, the LOW too, after the MEDIUM; a closed one stays out.
    const lowAt = prompt.indexOf('- reviewer#1:L1 L mechanical lib/A.ts:2: an open low one');
    expect(lowAt).toBeGreaterThan(prompt.indexOf('- reviewer-tests#1:M1 M'));
    expect(prompt).not.toContain('reviewer#1:M2');
    expect(prompt).not.toMatch(/There are no review findings for this round/);
    // The items are the round's findings file too, so a --new-agent retry and the delta review read them.
    expect(fs.readFileSync(path.join(scratch, 'findings-A-r1.md'), 'utf8')).toContain('reviewer-tests#1:M1');
  });

  it('refuses with one line when the reviewed task has no open item, no findings file and no red check (FR-144)', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks[0].review_items = [
      { key: 'reviewer#1:M1', code: 'M1', status: 'closed', severity: 'M', mark: 'mechanical', file: 'lib/A.ts', line: 1, text: 'placed', reviewer: 'reviewer', round: 1, disposition: { kind: 'batch', ref: 'batch' } },
    ];
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code).not.toBe(0);
    expect(r.all).toMatch(/NO FIX ROUND: A has no open review item, no findings file, no red gate or done command/);
    expect(r.all).not.toMatch(/Round cause/);
    expect(p.find().resumed ?? []).toEqual([]);
    expect(fs.existsSync(path.join(p.folder, 'scratch', 'prompt-A-r1.md'))).toBe(false);
  });

  const closedOnly = (q: { tasks: Record<string, unknown>[] }) => {
    q.tasks[0].review_items = [
      { key: 'reviewer#1:M1', code: 'M1', status: 'closed', severity: 'M', mark: 'mechanical', file: 'lib/A.ts', line: 1, text: 'placed', reviewer: 'reviewer', round: 1, disposition: { kind: 'batch', ref: 'batch' } },
    ];
  };

  // FIX-REVIEW-1812C-1 (M1): the cap ran first, so a task with nothing left to fix got a false owner question (exit 8).
  it('at max_fix_rounds with no open item: NO FIX ROUND, no cap question, and queue.json is untouched', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    closedOnly(q);
    q.tasks[0].max_fix_rounds = 1;
    q.tasks[0].resumed = [{ round: 1, reason: 'fix', time: '2026-12-18T10:00:00.000Z' }];
    fs.writeFileSync(file, JSON.stringify(q));
    const before = fs.readFileSync(file, 'utf8');
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.all).toMatch(/NO FIX ROUND: A has no open review item/);
    expect(r.all).not.toMatch(/FIX-ROUND CAP/);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    // With an open item the cap still asks the owner.
    q.tasks[0].review_items[0] = { ...(q.tasks[0].review_items as object[])[0], status: 'open', mark: 'fix-round', class: 'architecture', disposition: null };
    fs.writeFileSync(file, JSON.stringify(q));
    const capped = p.run(['resume', 'A', '--reason', 'fix']);
    expect(capped.code, capped.all).toBe(8);
    expect(capped.all).toMatch(/FIX-ROUND CAP: A has had 1 fix round/);
  });

  // ERR-ROUTE-UNKNOWN-1 fix round 1 (reviewer-security#1:M1, #1:M2): one project, one resume after another.
  it('a design finding this resume registers asks at once; the answer covers the findings it named, a later one gets its own question', () => {
    const p = reviewed({}, 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round access-control @ lib/A.ts:1 | [security-design] Lets the guard allow a push.');
    const file = path.join(p.folder, 'queue.json');
    const change = (f: (o: Task) => void) => {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      f(q.tasks.find((x: Task) => x.id === 'A'));
      fs.writeFileSync(file, JSON.stringify(q));
    };
    const questions = () => (JSON.parse(fs.readFileSync(file, 'utf8')).question ?? {}) as Record<string, { text: string }>;
    change((o) => {
      o.max_fix_rounds = 1;
      o.resumed = [{ round: 1, reason: 'fix', time: '2026-01-01T00:00:00.000Z' }];
    });
    // The finding is only in the reviewer's report: the resume itself puts it on the task.
    expect(p.find().review_items ?? []).toEqual([]);
    const first = p.run(['resume', 'A', '--reason', 'fix']);
    expect(first.code, first.all).toBe(8);
    expect(questions()['A.fixcap1'].text).toContain('Finding reviewer#1:M1: Lets the guard allow a push.');

    // A new design finding while the question is open (reviewer-security#2:M1): the question the owner may be reading stays.
    const asked = questions()['A.fixcap1'];
    change((o) => {
      o.review_items?.push({ ...o.review_items[0], key: 'reviewer#2:H1', code: 'H1', text: '[security-design] Lets the guard allow a delete.' } as Item);
    });
    const open = p.run(['resume', 'A', '--reason', 'fix']);
    expect(open.code, open.all).toBe(8);
    expect(questions()).toEqual({ 'A.fixcap1': asked });
    expect(p.run(['resolve', 'A.fixcap1', '--choice', '1']).code).toBe(0);

    // Then one question about the new one only.
    const second = p.run(['resume', 'A', '--reason', 'fix']);
    expect(second.code, second.all).toBe(8);
    expect(second.all).toContain('Owner question A.fixcap1.2 registered');
    expect(questions()['A.fixcap1.2'].text).toContain('Finding reviewer#2:H1: Lets the guard allow a delete.');
    expect(questions()['A.fixcap1.2'].text).not.toContain('reviewer#1:M1');
    expect(p.run(['resolve', 'A.fixcap1.2', '--choice', '1']).code).toBe(0);
    const third = p.run(['resume', 'A', '--reason', 'fix']);
    expect(third.code, third.all).toBe(0);
    expect(third.all).toContain("allowed by the owner's answer to A.fixcap1, A.fixcap1.2");
  });

  // FIXCAP-ONCE-1 (FR-182): the owner was asked again in every round about a finding they had answered.
  // The other cases are unit tests in lib/__tests__/doneCheck.test.ts.
  // e2e-ok: the question resume writes, the answer resolve --by owner records and the next resume must fit together
  it('a design finding the owner answered in fixcap0 and still open: the next resume starts the round and asks nothing', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const change = (f: (o: Task) => void) => {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      f(q.tasks[0]);
      fs.writeFileSync(file, JSON.stringify(q));
    };
    change((o) => {
      o.review_items = [
        { key: 'reviewer#1:M1', code: 'M1', status: 'open', severity: 'M', mark: 'fix-round', class: 'access-control', file: 'lib/A.ts', line: 1, text: '[security-design] Lets the guard allow a push.', reviewer: 'reviewer', round: 1, disposition: null },
      ] as unknown as Item[];
    });
    const asked = p.run(['resume', 'A', '--reason', 'fix']);
    expect(asked.code, asked.all).toBe(8);
    const answered = p.run(['resolve', 'A.fixcap0', '--choice', '1', '--by', 'owner']);
    expect(answered.code, answered.all).toBe(0);
    // The round that answer allowed has run (written here, to save one more CLI start).
    change((o) => {
      o.resumed = [{ round: 1, reason: 'fix', time: '2026-01-01T00:00:00.000Z' }];
    });
    const next = p.run(['resume', 'A', '--reason', 'fix']);
    expect(next.code, next.all).toBe(0);
    expect(next.all).toContain('the owner answered A.fixcap0 about the findings that need the owner');
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).question)).toEqual(['A.fixcap0']);
    expect(p.find().resumed).toHaveLength(2);
  });

  // FIXCAP-EARLY-1 (FR-203): the owner answered in the chat before resume had registered the question, and had to answer
  // again. When a question is needed is a unit test in lib/__tests__/fixcapEarly.test.ts.
  // e2e-ok: the question the stop hook's child registers, the answer resolve records and the resume must fit together
  it('FIXCAP-EARLY-1: the last report registers the question before resume, and resume with it answered asks nothing', async () => {
    const p = project();
    const queue = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    p.report(`${RES}\n\n# Report A\n`);
    expect(p.run(['receive', 'A']).code).toBe(0);
    expect(p.reviewerStopped()).toContain('no fix round question now');
    expect(queue().question ?? {}).toEqual({});

    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round security-design @ lib/A.ts:1 | the check refuses more than it must', after(p.find().review_at, 1));
    // The real SubagentStop event (reviewer-gap#1:L1): the hook itself starts the child, whose log says when it is done.
    expect(await p.reviewerStopEvent('rev1', 'reviewer')).toContain('A.fixcap0 is registered');
    const asked = queue();
    expect(Object.keys(asked.question)).toEqual(['A.fixcap0']);
    expect(asked.tasks[0].waiting_on).toEqual(['A.fixcap0']);
    expect(asked.tasks[0].blocks).toMatchObject([{ code: 'owner-question', registered: ['A.fixcap0'] }]);
    const list = p.run(['review-item', 'A']);
    expect(list.all).toContain('OWNER QUESTION A.fixcap0');
    expect(list.all).toContain(asked.question['A.fixcap0'].text);
    // The list is somebody reading the review: from now the blocker counts as acted on (lib/reportJoin.js).
    expect([asked, queue()].map((q) => q.tasks[0].blocks[0].early)).toEqual([true, undefined]);
    // Resume before the answer: the same question, not a new one.
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(8);
    const { early, ...same } = asked.question['A.fixcap0'];
    expect(early).toBe(true);
    expect(queue().question).toEqual({ 'A.fixcap0': same });

    const answered = p.run(['resolve', 'A.fixcap0', '--choice', '1', '--by', 'owner']);
    expect(answered.code, answered.all).toBe(0);
    const next = p.run(['resume', 'A', '--reason', 'fix']);
    expect(next.code, next.all).toBe(0);
    expect(p.find().resumed).toMatchObject([{ round: 1, reason: 'fix' }]);
    expect(Object.keys(queue().question)).toEqual(['A.fixcap0']);
  });

  // e2e-ok: what the child writes and what a close takes back must fit together in one queue file
  it('FIXCAP-EARLY-1: a round that needs no owner writes nothing, and closing the finding withdraws its question', () => {
    const p = reviewed({}, 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round correctness @ lib/A.ts:1 | the value is wrong');
    const queue = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    expect(p.reviewerStopped()).toContain('no fix round question now');
    expect(queue().question ?? {}).toEqual({});
    expect(p.find().review_items ?? []).toEqual([]);

    p.reviewer('rev1', 'reviewer', 'FINDINGS H=0 M=1 L=1\nFINDING M1 M fix-round security-design @ lib/A.ts:1 | the check refuses more than it must\nFINDING L1 L defer naming @ lib/A.ts:1 | the name is unclear', after(p.find().review_at, 1));
    expect(p.reviewerStopped()).toContain('A.fixcap0 is registered');
    // Fix round 1 (reviewer#1:L2): closed with --json, or before a plain list, the question stayed open and held the merge.
    const file = path.join(p.folder, 'queue.json');
    const open = fs.readFileSync(file, 'utf8');
    const closed = JSON.parse(open);
    closed.tasks[0].review_items[0].status = 'rejected';
    fs.writeFileSync(file, JSON.stringify(closed));
    expect(p.run(['review-item', 'A']).error).toContain('withdrew A.fixcap0');
    expect(queue().question ?? {}).toEqual({});
    // Fix round 2 (reviewer-security#2:M1): the id is spent, so the next question of the round gets another one.
    expect(queue().tasks[0].withdrawn_questions).toEqual(['A.fixcap0']);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(open), question: {}, tasks: [{ ...JSON.parse(open).tasks[0], waiting_on: [], blocks: [], withdrawn_questions: ['A.fixcap0'] }] }));
    // Printed for the owner (reviewer-security#2:L1): the orchestrator's own --reject no longer takes it away.
    expect(p.run(['review-item', 'A']).out).toContain('OWNER QUESTION A.fixcap0.2');
    // Closing another finding does not print it again (reviewer-tests#3:L2).
    const other = p.run(['review-item', 'A', 'L1', '--reject', 'false-positive', '--note', 'the name is clear as it is']);
    expect(other.code, other.all).toBe(0);
    expect(other.all).not.toContain('OWNER QUESTION');
    expect(p.run(['review-item', 'A', 'M1', '--reject', 'false-positive', '--note', 'the check is right as it is']).code).toBe(0);
    expect(Object.keys(queue().question)).toEqual(['A.fixcap0.2']);
    // FIXCAP-MOOT-1 (reviewer-security#1:M1): nor does the system close it, so it still holds the merge for the owner.
    expect(queue().resolved).toEqual([]);
    expect(p.find().waiting_on).toEqual(['A.fixcap0.2']);
    expect(((p.find().blocks ?? []) as { to?: string }[]).filter((b) => !b.to)).toMatchObject([{ code: 'owner-question', registered: ['A.fixcap0.2'] }]);
    fs.writeFileSync(file, open);
    const close = p.run(['review-item', 'A', 'M1', '--reject', 'false-positive', '--note', 'the check is right as it is', '--json']);
    expect(close.code, close.all).toBe(0);
    expect(close.error).toContain('withdrew A.fixcap0');
    expect(close.out).not.toContain('A.fixcap0');
    expect(queue().question ?? {}).toEqual({});
    expect(p.find().waiting_on).toEqual([]);
    expect(((p.find().blocks ?? []) as { to?: string }[]).filter((b) => !b.to)).toEqual([]);
  });

  // FIXCAP-MOOT-1 (reviewer-tests#1:L1): which findings keep a question is a unit test in lib/__tests__/fixcapEarly.test.ts.
  // e2e-ok: the close, git's own commit order and the report the stop hook's child registers decide together
  it('FIXCAP-MOOT-1: a question the system closed is opened again when a finding it names is reported again, and no second one is asked', () => {
    const M1 = 'FINDING M1 M fix-round security-design @ lib/A.ts:1 | the check refuses more than it must';
    const p = reviewed({}, `FINDINGS H=0 M=2 L=0\n${M1}\nFINDING M2 M fix-round security-design @ src/routes.ts:1 | the list lets one path through`);
    const file = path.join(p.folder, 'queue.json');
    const queue = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const openBlocks = () => ((p.find().blocks ?? []) as { to?: string }[]).filter((b) => !b.to);
    const ask = p.run(['resume', 'A', '--reason', 'fix']);
    expect(ask.code, ask.all).toBe(8);
    const { question } = queue();
    expect(Object.keys(question)).toEqual(['A.fixcap0']);
    // A LOW in a question comes from a queue written before ERR-ROUTE-LOW-1, so it is written here.
    const q = queue();
    q.tasks[0].review_items.find((x: Item) => x.key === 'reviewer#1:M2').severity = 'L';
    fs.writeFileSync(file, JSON.stringify(q));
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    p.g(['commit', '-q', '-am', 'fix: the check (reviewer#1:M1)'], p.worktree);
    const fixed = p.run(['review-item', 'A', 'M1', '--commit', p.g(['rev-parse', 'queue/A'])]);
    expect(fixed.code, fixed.all).toBe(0);
    expect(p.find().waiting_on).toEqual(['A.fixcap0']);
    const moot = p.run(['review-item', 'A', 'M2', '--reject', 'wont-fix', '--note', 'the list is right as it is']);
    expect(moot.code, moot.all).toBe(0);
    expect(moot.error).toContain('closed A.fixcap0 (system: ');
    expect(queue().resolutions['A.fixcap0']).toMatchObject({ by: 'system', answer: 'no answer needed: reviewer#1:M1, reviewer#1:M2 closed' });
    expect(p.find().waiting_on).toEqual([]);
    expect(openBlocks()).toEqual([]);

    // The review of the fix commit finds M1 again: the fix did not hold.
    const again = p.run(['receive', 'A']);
    expect(again.code, again.all).toBe(0);
    p.reviewer('rev2', 'reviewer', `FINDINGS H=0 M=1 L=0\n${M1}`, after(p.find().review_at, 2));
    expect(p.reviewerStopped()).toContain('A.fixcap0 is registered');
    expect(queue().question).toEqual(question);
    expect(queue().resolved).toEqual([]);
    expect(queue().resolutions).toEqual({});
    expect(p.find().waiting_on).toEqual(['A.fixcap0']);
    expect(openBlocks()).toMatchObject([{ code: 'owner-question', registered: ['A.fixcap0'] }]);
  });

  // reviewer-tests#3:M1: which rounds count as text only is a unit test in lib/__tests__/doneCheck.test.ts (FR-186).
  // e2e-ok: the class, the owned files and git's own commit count decide, in the stop hook's child and in resume alike
  it('FIXCAP-EARLY-1: a class U round that can only correct a text asks nothing at the last report, and resume starts it', () => {
    const p = reviewed({}, 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round security-design @ track-result.md:1 | the report names the wrong guard line');
    p.g(['reset', '-q', '--hard', 'develop'], p.worktree); // a read-only track: no commit on its branch
    const file = path.join(p.folder, 'queue.json');
    const questions = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).question ?? {});
    const as = (more: Partial<Task>) => {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.assign(q.tasks[0], { owned_files: ['plans/a.md'] }, more);
      fs.writeFileSync(file, JSON.stringify(q));
    };
    as({ class: 'U' });
    expect(p.reviewerStopped()).toContain('no fix round question now');
    expect(questions()).toEqual([]);
    // The same report on a class K task asks the owner, so the class is what lets the round through.
    const silent = fs.readFileSync(file, 'utf8');
    as({ class: 'K' });
    expect(p.reviewerStopped()).toContain('A.fixcap0 is registered');
    fs.writeFileSync(file, silent);
    const next = p.run(['resume', 'A', '--reason', 'fix']);
    expect(next.code, next.all).toBe(0);
    expect(questions()).toEqual([]);
    expect(p.find().resumed).toMatchObject([{ round: 1, reason: 'fix' }]);
  });

  // ASK-LESS-1: which reports count and which files are named are unit tests in lib/__tests__/doneCheck.test.ts.
  // e2e-ok: the reviewer's newest report, the answer resolve records and the resume that reads both must fit together
  it('ASK-LESS-1: an answered finding its own reviewer names on a FIXED line is closed and not asked about again, also beside a new finding', () => {
    const p = reviewed({}, 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round access-control @ lib/A.ts:1 | [security-design] Lets the guard allow a push.');
    const file = path.join(p.folder, 'queue.json');
    const asked = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).question ?? {});
    const ask = p.run(['resume', 'A', '--reason', 'fix']);
    expect(ask.code, ask.all).toBe(8);
    // Words of the owner's own beside the choice: that answer allows its own round only.
    const answered = p.run(['resolve', 'A.fixcap0', '--answer', 'Change the guard as the finding says, and log each refusal', '--by', 'owner']);
    expect(answered.code, answered.all).toBe(0);
    const round = p.run(['resume', 'A', '--reason', 'fix']);
    expect(round.code, round.all).toBe(0);
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    p.g(['commit', '-q', '-am', 'fix: the guard'], p.worktree);
    p.report(`${RES}\n\n# Report A, fix round\n`);
    const r2 = p.run(['receive', 'A']);
    expect(r2.code, r2.all).toBe(0);

    // Round 2 has another finding. Without a FIXED line the answered one is asked about again, as before.
    const OTHER = 'FINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical unchecked-error @ lib/A.ts:1 | the value is exported without a check';
    const before = fs.readFileSync(file, 'utf8');
    p.reviewer('rev2', 'reviewer', OTHER, after(p.find().review_at, 1));
    const without = p.run(['resume', 'A', '--reason', 'fix']);
    expect(without.code, without.all).toBe(8);
    expect(asked()).toEqual(['A.fixcap0', 'A.fixcap1']);

    // The same reviewer's newest report names it as fixed: it closes at the reviewed commit, and nothing is asked.
    fs.writeFileSync(file, before);
    p.reviewer('rev3', 'reviewer', `FIXED: reviewer#1:M1\n${OTHER}`, after(p.find().review_at, 2));
    const next = p.run(['resume', 'A', '--reason', 'fix']);
    expect(next.code, next.all).toBe(0);
    expect(next.all).toContain("closed by a green delta review or their own reviewer's FIXED line: reviewer#1:M1");
    expect(asked()).toEqual(['A.fixcap0']);
    const status = (key: string) => p.find().review_items?.find((x) => x.key === key);
    expect(status('reviewer#1:M1')).toMatchObject({ status: 'closed', disposition: { kind: 'fixed', ref: p.g(['rev-parse', 'queue/A']) } });
    expect(status('reviewer#2:M1')?.status).toBe('open');
  });

  // e2e-ok: the card resume writes and the files resolve adds from it must fit together
  it('ASK-LESS-1: the guard question resume registers names the files, and only the change-the-guard choice adds them', () => {
    const GUARD = 'plugin/scripts/orchestrator/lib/pushGuard.js';
    const p = reviewed({ protectedPaths: ['plugin/'] }, `FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round access-control @ ${GUARD}:12 | [security-design] Lets the guard allow a push.`);
    const file = path.join(p.folder, 'queue.json');
    const ask = p.run(['resume', 'A', '--reason', 'fix']);
    expect(ask.code, ask.all).toBe(8);
    const before = fs.readFileSync(file, 'utf8');
    const card = JSON.parse(before).question['A.fixcap0'] as { text: string; choices: string[] };
    expect(card.text).toContain(`also gives A the protected file the finding names: ${GUARD}.`);
    const CHANGE = 'Change the guard as the finding says';
    expect(card.choices).toContain(CHANGE);
    // While it is open, an answer to something else is not refused as if a file grant were pending (reviewer#2:M1).
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', 'Use the short name', '--by', 'owner']).all).not.toContain('resume --answer refused');
    for (const [i, choice] of card.choices.entries()) {
      fs.writeFileSync(file, before);
      const r = p.run(['resolve', 'A.fixcap0', '--choice', String(i + 1), '--by', 'owner']);
      expect(r.code, r.all).toBe(0);
      expect(p.find().owned_files, choice).toEqual(choice === CHANGE ? ['lib/A.ts', GUARD] : ['lib/A.ts']);
    }
  });

  // FIXCAP-ONCE-1 (reviewer-security#5:M1): the log rows and the picks are unit tests (lib/__tests__/loggedOwnerLine.test.ts).
  // e2e-ok: the row the push guard really logs, the resolve and decide that read it, and the queue they write must fit together
  it('an owner answer that quoted no chat line is stored with the line the guard logged, and a limit in it asks again next round', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const DC = require('../../../plugin/scripts/orchestrator/lib/doneCheck.js');
    const AA = require('../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
    const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const finding = { key: 'reviewer#1:M1', code: 'M1', status: 'open', severity: 'M', mark: 'fix-round', class: 'access-control', text: '[security-design] Lets the guard allow a push.', reviewer: 'reviewer', round: 1 };
    const inRound = (n: number) => ({ ...read().tasks[0], review_items: [finding], resumed: Array.from({ length: n }, (_, i) => ({ round: i + 1, reason: 'fix' })) });
    const cap = (n: number) => DC.fixCap(inRound(n), read(), {}, { route: true });
    const ask = (n: number) => {
      const q = read();
      // Asked before the owner's line (one minute old): a line answers no later question.
      L.setQuestion(q, DC.capQuestion(inRound(n), cap(n)), new Date(Date.now() - 5 * 60_000).toISOString());
      q.tasks[0].waiting_on = [`A.fixcap${n}`];
      fs.writeFileSync(file, JSON.stringify(q));
    };
    const transcript = path.join(p.folder, 'session.jsonl');
    // What the hook does before the command runs: the owner's newest line, no --owner-said on the call.
    const guard = (line: string, command: string) => {
      const row = { type: 'user', uuid: line, timestamp: new Date(Date.now() - 60_000).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: line } };
      fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
      const f = AA.overrideFinding(`${'raven' + 'seat'} ${command}`, { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(transcript, () => p.folder) });
      expect(f?.decision ?? 'none', command).not.toMatch(/deny|ask/);
    };

    ask(0);
    guard('ja, men bare i kveld', 'resolve A.fixcap0 --choice 1 --by owner');
    const one = p.run(['resolve', 'A.fixcap0', '--choice', '1', '--by', 'owner']);
    expect(one.code, one.all).toBe(0);
    expect(read().resolutions['A.fixcap0']).toMatchObject({ answer: 'Keep the guard as it is today', by: 'owner', owner_said: 'ja, men bare i kveld' });
    expect(cap(0).allowed).toBe(true);
    expect(cap(1)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });

    // An answer file: the guard's row has no question id.
    ask(1);
    const answers = path.join(p.folder, 'answers.json').replace(/\\/g, '/');
    fs.writeFileSync(answers, JSON.stringify([{ id: 'A.fixcap1', answer: 'recommended' }]));
    const digest = require('node:crypto').createHash('sha256').update(fs.readFileSync(answers)).digest('hex');
    guard('A.fixcap1 ja, men bare i kveld', `decide --apply ${answers} --digest ${digest} --by owner`);
    const two = p.run(['decide', '--apply', answers, '--digest', digest, '--by', 'owner']);
    expect(two.code, two.all).toBe(0);
    expect(read().resolutions['A.fixcap1']).toMatchObject({ by: 'owner', owner_said: 'A.fixcap1 ja, men bare i kveld' });
    expect(cap(2)).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });

    // FIXCAP-APPLY-1: a line only the environment has (a plain yes) does not hide the logged one.
    ask(2);
    guard('A.fixcap2 ja, men bare i kveld', 'resolve A.fixcap2 --choice 1 --by owner');
    const env = p.run(['resolve', 'A.fixcap2', '--choice', '1', '--by', 'owner'], undefined, { RAVENSEAT_OWNER_SAID: 'ja' });
    expect(env.code, env.all).toBe(0);
    expect(read().resolutions['A.fixcap2']).toMatchObject({ by: 'owner', owner_said: 'A.fixcap2 ja, men bare i kveld' });
    expect(cap(3)).toMatchObject({ allowed: false, questionId: 'A.fixcap3' });

    // FIXCAP-APPLY-1: an apply, which the guard logs no line for: the choice covers its own round only.
    ask(3);
    const ops = path.join(p.folder, 'ops.json');
    fs.writeFileSync(ops, JSON.stringify([{ op: 'resolve', id: 'A.fixcap3', choice: 1 }]));
    const applied = p.run(['apply', '--file', ops, '--by', 'owner'], undefined, { RAVENSEAT_OWNER_SAID: 'ja' });
    expect(applied.code, applied.all).toBe(0);
    expect(read().resolutions['A.fixcap3']).toMatchObject({ answer: 'Keep the guard as it is today', by: 'owner', owner_said: '[owner line unknown, stored by apply]' });
    expect(cap(3).allowed).toBe(true);
    expect(cap(4)).toMatchObject({ allowed: false, questionId: 'A.fixcap4' });

    // A damaged log never stops the resolve.
    ask(4);
    fs.appendFileSync(path.join(p.folder, AA.AUTO_SAID_FILE), '{"at":');
    const last = p.run(['resolve', 'A.fixcap4', '--choice', '1', '--by', 'owner']);
    expect(last.code, last.all).toBe(0);
    expect(cap(5)).toMatchObject({ allowed: false, questionId: 'A.fixcap5' });
  });

  it('a round the owner allowed by answering about the finding withdraws the open cap question and prints its id', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    closedOnly(q);
    Object.assign(q.tasks[0], {
      status: 'review',
      review_at: '2026-12-18T11:00:00.000Z',
      max_fix_rounds: 1,
      resumed: [{ round: 1, reason: 'fix', time: '2026-12-18T10:00:00.000Z' }],
      waiting_on: ['A.fixcap1', 'A-LOCK'],
    });
    q.tasks[0].review_items[0] = { ...q.tasks[0].review_items[0], status: 'open', mark: 'fix-round', class: 'architecture', disposition: null };
    q.question = {
      'A.fixcap1': { type: 'question', text: 'Another round?', source: 'fix-round cap (A)' },
      'A-LOCK': { type: 'question', text: 'Which lock should fix reviewer#1:M1?', category: 'architecture' },
    };
    q.resolved = ['A-LOCK'];
    q.resolutions = { 'A-LOCK': { time: '2026-12-18T12:00:00.000Z', answer: 'One lock per file', by: 'owner' } };
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('Withdrew A.fixcap1 (the owner allowed the round another way, no answer needed).');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(Object.keys(after.question)).toEqual(['A-LOCK']);
    expect(p.find().waiting_on).not.toContain('A.fixcap1');
  });

  // e2e-ok: the question resume writes and the next resume that takes it back must fit together in one queue file
  it('OWNER-ASK-FIX-1: a resume after every finding the asked question named is fixed withdraws it and starts the round', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const q = read();
    closedOnly(q);
    const open = { ...q.tasks[0].review_items[0], status: 'open', mark: 'fix-round', disposition: null };
    q.tasks[0].review_items = [{ ...open, class: 'architecture' }];
    fs.writeFileSync(file, JSON.stringify(q));
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(8);
    const asked = read();
    const [id] = Object.keys(asked.question);
    // FIXCAP-MECH-1: a mechanical architecture finding beside the code one (M3) asks nothing either.
    asked.tasks[0].review_items = [
      { ...open, class: 'architecture', status: 'closed', disposition: { kind: 'fixed', ref: 'a'.repeat(40) } },
      { ...open, key: 'reviewer#1:M2', code: 'M2', class: 'correctness', text: 'The value is wrong.' },
      { ...open, key: 'reviewer#1:M3', code: 'M3', class: 'architecture', mark: 'mechanical', text: 'One caller still uses the old module.' },
    ];
    fs.writeFileSync(file, JSON.stringify(asked));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain(`Withdrew ${id} (the findings it asked about are fixed, no answer needed).`);
    expect(read().question ?? {}).toEqual({});
    expect(p.find().waiting_on ?? []).toEqual([]);
  });

  // e2e-ok: the receipt the push guard writes and the edit command that settles it when it ends must fit together
  it('OWNER-ASK-FIX-1 (FR-217): a grant the edit refused gives the yes back; one that added the file uses it up', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const AA = require('../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
    const HOOKS = 'plugin/hooks/hooks.json';
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks.push({ ...q.tasks[0], id: 'T-2', title: 'Holds the file', branch: 'queue/T-2', owned_files: [HOOKS], review_items: [] });
    q.tasks[0].id = 'T-1';
    fs.writeFileSync(file, JSON.stringify(q));
    const transcript = path.join(p.folder, 'session.jsonl');
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const rows = [
      { type: 'assistant', timestamp: at(2), message: { role: 'assistant', id: 'm-1', content: [{ type: 'text', text: `May T-1 change ${HOOKS}?` }] } },
      { type: 'user', uuid: 'u-1', timestamp: at(1), origin: { kind: 'human' }, message: { role: 'user', content: 'ja' } },
    ];
    fs.writeFileSync(transcript, rows.map((x) => JSON.stringify(x)).join('\n'));
    const args = ['edit', 'T-1', '--add-files', HOOKS, '--by', 'owner'];
    const guard = () => AA.overrideFinding(`${'raven' + 'seat'} ${args.join(' ')}`, { ask: false, queueWork: true, boardPort: 2000, ownerAssent: 'loose', ...AA.ownerAnswerOptions(transcript, () => p.folder) })?.decision ?? 'allow';
    expect([guard(), guard()]).toEqual(['allow', 'deny']);
    const held = p.run(args);
    expect(held.code, held.all).not.toBe(0);
    expect(held.all).toContain('NOT ADDED');
    expect([guard(), guard()]).toEqual(['allow', 'deny']);
    const free = JSON.parse(fs.readFileSync(file, 'utf8'));
    free.tasks.pop();
    fs.writeFileSync(file, JSON.stringify(free));
    const added = p.run(args);
    expect(added.code, added.all).toBe(0);
    expect(guard()).toBe('deny');
  });

  it('OWNER CALL below the cap names only the cause that goes to the owner, not an unknown one beside it', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    closedOnly(q);
    const open = { ...q.tasks[0].review_items[0], status: 'open', mark: 'fix-round', disposition: null };
    q.tasks[0].review_items = [{ ...open, class: 'architecture' }, { ...open, key: 'reviewer#1:M2', code: 'M2', class: 'mystery' }];
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(8);
    expect(r.all).toContain('OWNER CALL: A has a cause that needs the owner (architecture);');
  });

  // cicd-RV133 (ERR-ROUTE-UNKNOWN-1 tests#2:L1): the task's own cap is above errorRoute.hardCap, so the head names hardCap.
  it('an unknown cause at errorRoute.hardCap, below the task\'s own cap: FIX-ROUND CAP names the hard cap', () => {
    const p = project({ errorRoute: { hardCap: 2 } });
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    closedOnly(q);
    q.tasks[0].review_items[0] = { ...q.tasks[0].review_items[0], status: 'open', class: 'mystery', disposition: null };
    q.tasks[0].max_fix_rounds = 12;
    q.tasks[0].resumed = [1, 2].map((round) => ({ round, reason: 'fix', time: `2026-12-18T1${round}:00:00.000Z` }));
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(8);
    expect(r.all).toContain('FIX-ROUND CAP: A has had 2 fix round(s) (cap 2);');
    expect(p.find().resumed).toHaveLength(2);
  });

  // cicd-RV133 (ERR-ROUTE-UNKNOWN-1 tests#2:L3): the plateau reads the task again after the registration, as the cap does.
  it('a round the owner allowed for a design finding this resume registers is not asked about again as a plateau', () => {
    const p = reviewed({ fixPlateau: true }, 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round access-control @ lib/A.ts:1 | [security-design] Lets the guard allow a push.');
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    // One fix round ran and committed nothing, and the owner answered about the finding before it is on the task.
    Object.assign(q.tasks[0], {
      max_fix_rounds: 1,
      resumed: [{ round: 1, reason: 'fix', time: '2026-01-01T00:00:00.000Z', tip: p.g(['rev-parse', 'queue/A']) }],
      attempts: [{ id: 'a1', client: 'claude', role: 'track', round: 1, state: 'ended', reserved: '2026-01-01T00:00:00.000Z', started: '2026-01-01T00:00:00.000Z', ended: '2026-01-01T01:00:00.000Z' }],
    });
    const write = () => fs.writeFileSync(file, JSON.stringify(q));
    q.question = { 'A-GUARD': { type: 'question', text: 'What should the guard do about reviewer#1:M1?', category: 'architecture', track: 'A' } };
    q.resolved = ['A-GUARD'];
    q.resolutions = { 'A-GUARD': { time: new Date(Date.now() + 120_000).toISOString(), answer: 'Deny it', by: 'owner' } };
    write();
    expect(p.find().review_items ?? []).toEqual([]);
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.all).not.toContain('FIX-ROUND PLATEAU');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain("allowed by the owner's answer");
  });

  // KS-S61 review (reviewer-tests#2:M1): a task back from a park may have its conflict found by the re-entry check, which
  // runs after the refusal point, so a re-entry is never refused.
  it('a reviewed task with every item closed but back from a park (reentry) is not refused', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    closedOnly(q);
    q.tasks[0].reentry = { at: new Date().toISOString(), by: 'continue' };
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.all).not.toMatch(/NO FIX ROUND/);
    expect(r.code, r.all).toBe(0);
    expect(fs.existsSync(path.join(p.folder, 'scratch', 'prompt-A-r1.md'))).toBe(true);
  });

  // KS-S61 review (tests#2:L1): open LOW items only: the brief lists them and the cause line names them.
  it('open LOW items only: the brief lists them and the cause line names them, not "no findings with a severity"', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks[0].review_items = [
      { key: 'reviewer#1:L1', code: 'L1', status: 'open', severity: 'L', mark: 'fix-round', class: 'correctness', file: 'lib/A.ts', line: 4, text: 'a low one the round fixes', reviewer: 'reviewer', round: 1, disposition: null },
    ];
    fs.writeFileSync(file, JSON.stringify(q));
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/Round cause: unclear \(1 open LOW review item\(s\) only: reviewer#1:L1\)/);
    expect(r.all).not.toMatch(/no findings with a severity/);
    expect(fs.readFileSync(path.join(p.folder, 'scratch', 'prompt-A-r1.md'), 'utf8')).toContain('- reviewer#1:L1 L fix-round lib/A.ts:4: a low one the round fixes');
  });
});

// FIXBRIEF-EMPTY-1 (FR-145, FR-147): review-item closes a reviewer-tests finding with the commit that adds its test, and
// --map moves a before-merge LOW to a task with --note (kind task, never a rejection).
describe('review-item: a test commit for a reviewer-tests finding, and a before-merge LOW moved by --map', () => {
  const item = (key: string, over: Record<string, unknown> = {}) => ({
    key,
    code: key.split(':')[1],
    status: 'open',
    severity: 'M',
    mark: 'mechanical',
    class: 'correctness',
    file: 'lib/A.ts',
    line: 1,
    text: 'the new branch has no test',
    reviewer: key.split('#')[0],
    round: 1,
    disposition: null,
    ...over,
  });
  const withItems = (p: Project, items: object[], more: object[] = []) => {
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks[0].review_items = items;
    q.tasks.push(...more);
    fs.writeFileSync(file, JSON.stringify(q));
  };

  it('REVIEW-MIX-1: a gap finding closed with --commit gets gap_only in the finding log, read against the other reviewers\' items', () => {
    const p = project();
    withItems(p, [
      item('reviewer-gap#1:M1', { mark: 'fix-round' }),
      item('reviewer-gap#1:M2', { mark: 'fix-round', line: 40 }),
      item('reviewer#1:L1', { severity: 'L', mark: 'defer', line: 5 }),
    ]);
    for (const key of ['reviewer-gap#1:M1', 'reviewer-gap#1:M2']) {
      const r = p.run(['review-item', 'A', key, '--commit', p.g(['rev-parse', 'queue/A']), '--fixed-elsewhere', 'the track commit fixes it']);
      expect(r.code, r.all).toBe(0);
    }
    expect(p.findingRows().map((x) => [x.item, x.gap_only])).toEqual([
      ['reviewer-gap#1:M1', false], // reviewer#1:L1 is 4 lines away
      ['reviewer-gap#1:M2', true],
    ]);
  });

  it('--round 1 --commit closes a reviewer-tests finding when the commit adds a test file of the named file (FR-145)', () => {
    const p = project();
    const reviewed = { sha: p.g(['rev-parse', 'queue/A']) }; // the commit the review covered, before the test commit
    withItems(p, [
      item('reviewer-tests#1:M1', reviewed),
      item('reviewer-tests#1:M2', { file: 'lib/c.ts', text: 'c has no test' }),
      item('reviewer#1:M3', { text: 'not a tests finding: the file rule stands' }),
    ]);
    fs.mkdirSync(path.join(p.worktree, 'lib', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(p.worktree, 'lib', '__tests__', 'A.test.ts'), "import { a } from '../A';\n");
    p.g(['add', '--', 'lib/__tests__/A.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: A'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    // REVIEW-FIX-PROOF-1: neither the reviewed commit nor one that only deletes the test closes it, with real git.
    p.g(['rm', '-q', '--', 'lib/__tests__/A.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: gone'], p.worktree);
    for (const no of [reviewed.sha, p.g(['rev-parse', 'queue/A'])])
      expect(p.run(['review-item', 'A', '--round', '1', '--commit', no]).all).toMatch(/not closed: reviewer-tests#1:M1 .*next: fix it in a commit after the review/);
    const r = p.run(['review-item', 'A', '--round', '1', '--commit', sha]);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A reviewer-tests#1:M1 closed: fixed .*fixed by a test of lib\/A\.ts: lib\/__tests__\/A\.test\.ts/);
    expect(r.all).toMatch(/not closed: reviewer-tests#1:M2 .*does not change lib\/c\.ts/);
    expect(r.all).toMatch(/not closed: reviewer#1:M3 .*does not change lib\/A\.ts/);
    const byKey = (k: string) => p.find().review_items?.find((x) => x.key === k);
    expect(byKey('reviewer-tests#1:M1')?.disposition).toMatchObject({ kind: 'fixed', ref: sha });
    expect(byKey('reviewer-tests#1:M2')?.status).toBe('open');
    expect(byKey('reviewer#1:M3')?.status).toBe('open');
  });

  it('--round 1 --commit closes a reviewer-tests finding when the commit renames its test to another test file, with real git (REVIEW-FIX-PROOF-1)', () => {
    const p = project();
    const dir = path.join(p.worktree, 'lib', '__tests__');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'A.test.ts'), "import { a } from '../A';\n");
    p.g(['add', '--', 'lib/__tests__/A.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: A'], p.worktree);
    withItems(p, [item('reviewer-tests#1:M1', { sha: p.g(['rev-parse', 'queue/A']) })]);
    // Another stem, so the new path alone is no test of lib/A.ts: only the rename git reports can close the finding.
    p.g(['mv', '--', 'lib/__tests__/A.test.ts', 'lib/__tests__/AMore.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: moved'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['review-item', 'A', '--round', '1', '--commit', sha]);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A reviewer-tests#1:M1 closed: fixed .*fixed by a test of lib\/A\.ts: lib\/__tests__\/AMore\.test\.ts/);
    expect(p.find().review_items?.[0].disposition).toMatchObject({ kind: 'fixed', ref: sha });
  });

  it('--commit on one test finding takes any changed test file; not for another finding, in a --round, or a deleted test (FR-157)', () => {
    const p = project();
    const reviewed = { sha: p.g(['rev-parse', 'queue/A']) }; // the commit the review covered, before the test commits
    withItems(p, [
      item('reviewer-tests#1:M1', { class: 'test-weakening', ...reviewed }),
      item('reviewer-gap#1:M2', { class: 'test-weakening', ...reviewed }),
      item('reviewer-tests#1:M3', reviewed),
      item('reviewer#1:M4', reviewed),
    ]);
    const test = path.join(p.worktree, 'tests', 'behaviour.test.ts');
    fs.mkdirSync(path.dirname(test), { recursive: true });
    fs.writeFileSync(test, "import { a } from '../lib/A';\n");
    p.g(['add', '--', 'tests/behaviour.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: behaviour'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    p.g(['rm', '-q', '--', 'tests/behaviour.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: gone'], p.worktree);
    const gone = p.g(['rev-parse', 'queue/A']);
    const status = () => p.find().review_items?.map((x) => x.status);

    // A round names no finding, and the deleting commit adds no test: nothing closes.
    p.run(['review-item', 'A', '--round', '1', '--commit', sha]);
    expect(p.run(['review-item', 'A', 'reviewer-tests#1:M1', '--commit', gone]).code).not.toBe(0);
    expect(status()).toEqual(['open', 'open', 'open', 'open']);

    const one = p.run(['review-item', 'A', 'reviewer-tests#1:M1', '--commit', sha]);
    expect(one.all).toMatch(/reviewer-tests#1:M1 closed: fixed .*\(fixed by a test: tests\/behaviour\.test\.ts\)/);
    const map = p.run(['review-item', 'A', '--map', `reviewer-gap#1:M2=fixed:${sha},reviewer-tests#1:M3=fixed:${sha}`]);
    expect(map.code, map.all).toBe(0);
    const other = p.run(['review-item', 'A', 'reviewer#1:M4', '--commit', sha]);
    expect(other.all).toMatch(/Not closed: .*does not change lib\/A\.ts/);
    expect(status()).toEqual(['closed', 'closed', 'closed', 'open']);
  });

  it('a unique stem: a test in another folder (tests/orchestrator/lib/__tests__/testRun.test.ts) closes a finding on cli/testRun.mjs through git ls-files (FR-145, KS-S61 review tests#4:M1)', () => {
    const p = project();
    // The named file is tracked on the base (git ls-files in the repo lists it); the fix commit adds only the test, in a
    // folder that is not the named file's, so only the unique-stem rule (checkCommit -> repoFiles) can close the item.
    fs.mkdirSync(path.join(p.repo, 'cli'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'cli', 'testRun.mjs'), 'export const run = 1;\n');
    p.g(['add', '--', 'cli/testRun.mjs']);
    p.g(['commit', '-q', '-m', 'feat: testRun']);
    withItems(p, [item('reviewer-tests#1:M1', { file: 'cli/testRun.mjs', text: 'testRun has no test', sha: p.g(['rev-parse', 'queue/A']) })]);
    const dir = path.join(p.worktree, 'tests', 'orchestrator', 'lib', '__tests__');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'testRun.test.ts'), "import { run } from '../../../../cli/testRun.mjs';\n");
    p.g(['add', '--', 'tests/orchestrator/lib/__tests__/testRun.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: testRun'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['review-item', 'A', '--round', '1', '--commit', sha]);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(
      /A reviewer-tests#1:M1 closed: fixed .*fixed by a test of cli\/testRun\.mjs: tests\/orchestrator\/lib\/__tests__\/testRun\.test\.ts/,
    );
    expect(p.find().review_items?.find((x) => x.key === 'reviewer-tests#1:M1')?.disposition).toMatchObject({
      kind: 'fixed',
      ref: sha,
    });
  });

  it('cicd-RV115: a same-stem file added only on the branch makes the stem ambiguous, so a test in another folder does not close it (KS-S61 tests#4:L1)', () => {
    const p = project();
    fs.mkdirSync(path.join(p.repo, 'cli'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'cli', 'testRun.mjs'), 'export const run = 1;\n');
    p.g(['add', '--', 'cli/testRun.mjs']);
    p.g(['commit', '-q', '-m', 'feat: testRun']);
    withItems(p, [item('reviewer-tests#1:M1', { file: 'cli/testRun.mjs', text: 'testRun has no test', sha: p.g(['rev-parse', 'queue/A']) })]);
    // The branch adds a second non-test testRun (only in its own tree, never in the main tree's index) and the test.
    fs.mkdirSync(path.join(p.worktree, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(p.worktree, 'lib', 'testRun.js'), 'module.exports = 2;\n');
    const dir = path.join(p.worktree, 'tests', 'orchestrator', 'lib', '__tests__');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'testRun.test.ts'), "import { run } from '../../../../cli/testRun.mjs';\n");
    p.g(['add', '--', 'lib/testRun.js', 'tests/orchestrator/lib/__tests__/testRun.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: testRun'], p.worktree);
    const sha = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['review-item', 'A', '--round', '1', '--commit', sha]);
    // Red before: the main tree's index alone saw one testRun, so the unique-stem rule closed the item.
    expect(r.all).not.toMatch(/reviewer-tests#1:M1 closed/);
    expect(p.find().review_items?.find((x) => x.key === 'reviewer-tests#1:M1')?.status).toBe('open');
  });

  // e2e-ok: the commit check on real git, the one queue write for several items and the holder defer-all reads from it must fit together
  it('several keys in one call close all or none, and --defer-all-L leaves out a finding another task holds', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const a0 = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0];
    const t = { ...a0, id: 'T', title: 'Task T', status: 'waiting', branch: undefined, started: undefined, owned_files: ['lib/t.ts'], review_items: [], bonus: [{ time: '2026-12-01T00:00:00.000Z', text: 'Review finding(s) from A placed here: reviewer#1:L3 (no file): held' }] };
    const low = (code: string) => item(`reviewer#1:${code}`, { severity: 'L', mark: 'defer', file: null, line: null, text: `low ${code}` });
    withItems(p, [low('L1'), low('L3'), item('reviewer#1:M1', { file: null, line: null })], [t]);
    const state = () => Object.fromEntries((p.find().review_items ?? []).map((x) => [x.key.split(':')[1], x.disposition?.kind ?? x.status]));
    // The commit names L1 only: it would close L1 alone, so M1 refuses both.
    p.g(['commit', '-q', '--allow-empty', '-m', 'fix: reviewer#1:L1'], p.worktree);
    const bad = p.run(['review-item', 'A', 'L1', 'M1', '--commit', p.g(['rev-parse', 'queue/A'])]);
    expect(bad.code).not.toBe(0);
    expect(bad.all).toMatch(/Nothing closed: 1 problem.*\n\s*reviewer#1:M1: not named in the commit message/);
    expect(state()).toEqual({ L1: 'open', L3: 'open', M1: 'open' });
    const moved = p.run(['review-item', 'A', 'L1', 'M1', '--task', 'T', '--note', 'they fit in T']);
    expect(moved.code, moved.all).toBe(0);
    expect((p.find('T').bonus as { findings?: number }[])[1]).toMatchObject({ findings: 2 });
    const d = p.run(['review-item', 'A', '--defer-all-L']);
    expect(d.all).toMatch(/left out reviewer#1:L3: T already holds it[\s\S]*no open deferrable LOW findings left to defer/);
    expect(state()).toEqual({ L1: 'task', L3: 'open', M1: 'task' });
  });

  it('--map moves a before-merge LOW to a task with --note, as kind task; without --note the map changes nothing (FR-147)', () => {
    const p = project();
    const file = path.join(p.folder, 'queue.json');
    const a0 = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0];
    const t = { ...a0, id: 'T', title: 'Task T', status: 'waiting', branch: undefined, started: undefined, owned_files: ['lib/t.ts'], review_items: [] };
    withItems(p, [item('reviewer#1:L1', { severity: 'L', mark: 'before-merge', file: null, line: null, text: 'a WIRE line on a file the track only reads' })], [t]);
    const refused = p.run(['review-item', 'A', '--map', 'reviewer#1:L1=T']);
    expect(refused.code).not.toBe(0);
    expect(refused.all).toMatch(/Nothing changed.*\n.*needs one sentence, --note/);
    const r = p.run(['review-item', 'A', '--map', 'reviewer#1:L1=T', '--note', 'the WIRE line lands with T']);
    expect(r.code, r.all).toBe(0);
    expect(r.all).toMatch(/A reviewer#1:L1 closed: task T \(the WIRE line lands with T\)/);
    expect(p.find().review_items?.[0]?.disposition).toMatchObject({ kind: 'task', ref: 'T', note: 'the WIRE line lands with T' });
    expect(JSON.stringify(p.find('T').bonus)).toContain('reviewer#1:L1');
    expect(p.findingRows().at(-1)?.disposition?.kind).toBe('task');
  });
});

// CLW-3: a reviewer run by hand in another client answers in a file in the review folder (<scratch>/rev-<id>,
// review_package): review-<type>-<client>.md, with the binding line of its prompt copied in. The rules are unit tested
// in lib/__tests__/reviewFileReports.test.ts; these smoke tests run them through receive and merge.
describe('reviewer FINDINGS from a file feed the merge gate (CLW-3)', () => {
  /** Task A received, and a writer for the hand-run reviewer's answer file (mtime after the receive). */
  const received = (config: object = { review: { missingStop: true } }) => {
    const p = project(config);
    p.report(`${RES}\n\n# Report A\n`);
    const rec = p.run(['receive', 'A']);
    expect(rec.code, rec.all).toBe(0);
    const binding = p.promptOf('reviewer').match(/Review binding: commit [0-9a-f]{40}, review round \d+/)?.[0] ?? '';
    expect(binding).not.toBe('');
    const answer = (name: string, text: string) => {
      const file = path.join(String(p.find().review_package), name);
      fs.writeFileSync(file, text);
      const t = Date.now() / 1000 + 120;
      fs.utimesSync(file, t, t);
    };
    return { p, binding, answer };
  };

  it('an unbound file report is not counted; a bound HIGH in review-reviewer-codex.md stops the merge and becomes an item', () => {
    const { p, binding, answer } = received();
    answer('review-reviewer-codex.md', 'FINDINGS H=0 M=0 L=0');
    const unbound = p.run(['merge', 'A', '--without-fill']);
    expect(unbound.code).not.toBe(0);
    expect(unbound.all).toMatch(/reviewer answered in review-reviewer-codex\.md with no review binding line/);
    answer('review-reviewer-codex.md', `${binding}\n\nFINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check`);
    const tip = p.g(['rev-parse', 'develop']);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/HIGH finding\(s\) in the newest review: reviewer H=1/);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect((p.find().review_items ?? []).map((x) => x.key)).toContain('reviewer#1:codex-H1');
  });

  // e2e-ok: which command reads the report again is decided in each one (review-item, receive, merge), so only the real ones prove that no finding is lost
  it('REVIEW-COUNT-1: a first answer whose second run is still going becomes an item only at a new receive, or past the review gate', () => {
    const { p, binding, answer } = received({}); // the default config: a missing review only warns
    const going = (text: string) => {
      const beside = (ext: string, value: object) => fs.writeFileSync(path.join(String(p.find().review_package), `reviewer-reviewer.${ext}.json`), JSON.stringify(value));
      beside('run', { schema: 'ravenseat.helper.v1', run: 'r-1', client: 'codex', role: 'reviewer' });
      beside('state', { run: 'r-1', pid: process.pid, outcome: 'running', started_at: new Date().toISOString() });
      answer('review-reviewer-codex.md', `${binding}\n\n${text}`);
    };
    const keys = () => (p.find().review_items ?? []).map((x) => x.key);
    going('FINDING M1 M fix-round other @ lib/A.ts:1 | the first thing');
    const listed = p.run(['review-item', 'A']);
    expect(listed.code, listed.all).toBe(0);
    expect(keys()).toEqual([]);
    const again = p.run(['receive', 'A']); // it deletes the folder, and the second run ends with it
    expect(again.code, again.all).toBe(0);
    expect(keys()).toEqual(['reviewer#1:codex-M1']);
    going('FINDING L1 L defer other @ - | another thing');
    const file = path.join(p.folder, 'queue.json');
    const before = fs.readFileSync(file, 'utf8');
    const done = p.run(['set', 'A', 'done']);
    expect(done.code, done.all).toBe(0);
    expect(keys()).toEqual(['reviewer#1:codex-M1', 'reviewer#1:codex-L1']);
    fs.writeFileSync(file, before);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).toMatch(/WARNING review: no FINDINGS report after the last receive from reviewer/);
    expect(m.all).toMatch(/WARNING review items: A has 2 open review item/); // recorded before the merge, not only at its done step
    expect(keys()).toEqual(['reviewer#1:codex-M1', 'reviewer#1:codex-L1']);
  });

  it('a bound clean file report passes the gate; a file of a client the host runs as an agent is ignored', () => {
    const { p, binding, answer } = received();
    answer('review-reviewer-claude.md', `${binding}\n\nFINDINGS H=0 M=0 L=0`);
    expect(p.run(['merge', 'A', '--without-fill']).all).toMatch(/no FINDINGS report after the last receive from reviewer/);
    answer('review-reviewer-antigravity.md', `${binding}\n\nFINDINGS H=0 M=0 L=0`);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).not.toMatch(/no FINDINGS report/);
    expect(p.find().status).toBe('done');
  });
});

// SCOPE-ASK-1: a lifecycle on one track (TEST-CONSOL-1). The rules alone: lib/__tests__/reviewItems.test.ts.
describe('a left-out part of approved work goes to the owner', () => {
  type Q = { text: string; context: string; recommendation: string; choices: string[]; type?: string };
  const drift = (code: string, at: string, text: string) => `FINDING ${code} M fix-round scope-drift @ ${at} | ${text}`;
  const ANSWER = [
    'FINDINGS H=0 M=6 L=1',
    drift('M1', 'lib/A.ts:1', 'the export button is missing'),
    drift('M2', 'lib/A.ts:2', 'the help text is missing'),
    drift('M3', 'src/routes.ts:1', 'the route is not wired'),
    'FINDING M4 M fix-round unchecked-error @ lib/A.ts:4 | the result is ignored',
    drift('M5', 'lib/A.ts:5', 'the limit is missing'),
    drift('M6', 'lib/A.ts:6', 'the search field is missing'),
    'FINDING L1 L defer scope-drift @ lib/A.ts:7 | a label differs from the plan',
  ].join('\n');
  let p: Project;
  const file = () => path.join(p.folder, 'queue.json');
  const queue = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as { question?: Record<string, Q>; resolutions?: Record<string, { by: string }>; tasks: Task[] };
  const change = (fn: (q: ReturnType<typeof queue>) => void) => {
    const q = queue();
    fn(q);
    fs.writeFileSync(file(), JSON.stringify(q));
  };
  const item = (code: string) => (p.find().review_items ?? []).find((x) => x.key === `reviewer#1:${code}`) as Item;
  const ok = (...args: string[]) => {
    const r = p.run(args);
    expect(r.code, r.all).toBe(0);
    return r.all;
  };

  beforeAll(() => {
    p = reviewed({}, ANSWER);
    change((q) => {
      const a = q.tasks[0];
      a.acceptance = ['The list has an export button', 'Each field has a help text'];
      a.attempts = [{ delivered_sha: p.g(['rev-parse', 'queue/A']) }]; // the delivery the answer is given for
      a.wiring = [{ id: 'W1', file: 'src/routes.ts', text: 'add the route', status: 'open' }];
      q.tasks.push({ ...a, id: 'B', title: 'Task B', status: 'waiting', branch: null, owned_files: ['lib/B.ts'], wiring: [], review_items: [], review_at: undefined } as unknown as Task);
    });
  });

  it('a question that cannot be written leaves the item open, and the call says so', () => {
    change((q) => (q.question = { 'A.scope1': { type: 'broken', text: 'A (Task A): damaged' } as unknown as Q }));
    const said = ok('review-item', 'A', 'M1', '--reject', 'wont-fix', '--note', 'it can wait');
    expect(said).toMatch(/A reviewer#1:M1 stays open: .*A\.scope1 could not be written \(.*type must be/);
    expect(item('M1')).toMatchObject({ status: 'open' });
    expect(p.find().merge_waiting_on ?? []).toEqual([]);
    change((q) => delete q.question);
  });

  it('a MEDIUM rejected as wont-fix stays open, with one question and only this merge waiting; the next one joins it', () => {
    const said = ok('review-item', 'A', 'M1', '--reject', 'wont-fix', '--note', 'the old menu has it');
    expect(said).toMatch(/A reviewer#1:M1 stays open: .*the owner is asked \(A\.scope1\)\. Only the merge of A waits/);
    expect(item('M1')).toMatchObject({ status: 'open', disposition: null });
    // Moved to a task: it joins the open question, and the other task gets nothing.
    expect(ok('review-item', 'A', '--map', 'M2=B', '--note', 'B does it later')).toMatch(/reviewer#1:M2 stays open/);
    const q = queue();
    expect(Object.keys(q.question ?? {})).toEqual(['A.scope1']);
    const card = (q.question as Record<string, Q>)['A.scope1'];
    expect(card.text).toContain('The list has an export button');
    expect(card.text).toMatch(/M1 \(lib\/A\.ts:1\): the export button is missing\. Reason given \(rejected as wont-fix\): the old menu has it\..*M2 .*\(moved to task B\): B does it later\./);
    expect(card).toMatchObject({ recommendation: 'Keep it as delivered', choices: ['Keep it as delivered', 'Fix it'] });
    expect(card.context).toContain('B does it later');
    expect(p.find()).toMatchObject({ merge_waiting_on: ['A.scope1'], waiting_on: [] });
    expect(JSON.stringify(p.find('B'))).not.toMatch(/help text is missing|scope1/);
    expect(p.findingRows()).toEqual([]);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/A is held from merging: owner question A\.scope1 is open/);
  });

  it('no question: another class, a LOW, one that open wiring covers, and one that was fixed', () => {
    ok('review-item', 'A', 'M4', '--reject', 'pre-existing', '--note', 'as before');
    ok('review-item', 'A', 'L1', '--reject', 'wont-fix', '--note', 'the new label is better');
    ok('review-item', 'A', 'M3', '--reject', 'wont-fix', '--note', 'W1 adds it');
    ok('review-item', 'A', 'M5', '--done', 'the limit is set in the dashboard');
    for (const code of ['M4', 'L1', 'M3', 'M5']) expect(item(code).status, code).toBe('closed');
    expect(Object.keys(queue().question ?? {})).toEqual(['A.scope1']);
  });

  it('only the owner answers it; "Fix it" leaves both open and the merge held, and a later close asks again', () => {
    const no = p.run(['resolve', 'A.scope1', '--choice', '1']);
    expect(no.code).not.toBe(0);
    expect(no.all).toMatch(/Nothing resolved: A\.scope1 .*only the owner answers it/);
    expect(queue().resolutions ?? {}).toEqual({});
    expect(ok('resolve', 'A.scope1', '--choice', '2', '--by', 'owner')).toMatch(/A reviewer#1:M1, reviewer#1:M2 stays open, and the merge waits for a fix round/);
    expect([item('M1').status, item('M2').status]).toEqual(['open', 'open']);
    expect(p.run(['merge', 'A', '--without-fill']).all).toMatch(/the owner answered "Fix it" to A\.scope1, so it waits until a fix round has delivered/);
    expect(ok('review-item', 'A', 'M1', 'M2', '--batch')).toMatch(/reviewer#1:M1, reviewer#1:M2 stay open: .*\(A\.scope1\.2\)/);
    expect(p.find().merge_waiting_on).toEqual(['A.scope1.2']);
    expect(queue().tasks.map((t) => t.id)).toEqual(['A', 'B']);
  });

  it('a question whose finding is fixed meanwhile is closed by the system, and the merge waits no more for it', () => {
    change((q) => {
      const a = q.tasks[0];
      (a.review_items as Item[]).find((x) => x.key === 'reviewer#1:M6')!.key = 'reviewer#2:M6';
    });
    ok('review-item', 'A', 'reviewer#2:M6', '--reject', 'false-positive', '--note', 'it is there');
    expect(p.find().merge_waiting_on).toEqual(['A.scope1.2', 'A.scope2']);
    expect(ok('review-item', 'A', 'reviewer#2:M6', '--done', 'the field is in the header')).toMatch(/closed A\.scope2 \(system/);
    expect(p.find().merge_waiting_on).toEqual(['A.scope1.2']);
    expect(queue().resolutions?.['A.scope2'].by).toBe('system');
  });

  it('"Keep it as delivered" closes both with the answer as the note, and the merge goes on; a keep in free text names that command', () => {
    expect(ok('resolve', 'A.scope1.2', '--answer', 'leave it out', '--by', 'owner')).toMatch(
      /A reviewer#1:M1, reviewer#1:M2 stays open and the merge waits: .*resolve A\.scope1\.2 --choice 1 --by owner/,
    );
    expect(ok('resolve', 'A.scope1.2', '--choice', '1', '--by', 'owner')).toMatch(/A reviewer#1:M1, reviewer#1:M2 closed with the owner's answer/);
    for (const code of ['M1', 'M2'])
      expect(item(code)).toMatchObject({ status: 'closed', by: 'owner', disposition: { kind: 'rejected', ref: 'wont-fix', note: 'owner answered A.scope1.2: Keep it as delivered' } });
    expect(p.findingRows().filter((r) => ['reviewer#1:M1', 'reviewer#1:M2'].includes(r.item))).toHaveLength(2);
    change((q) => (q.tasks[0].wiring = []));
    ok('merge', 'A', '--without-fill');
    expect(p.find().status).toBe('done');
  });
});

// REVIEW-GATE-HOLES-1 (audit 18.12 #5): a hand `set <id> done` (the end of a report delivery, class U) runs the merge's
// review gate and registers the findings first, so a bound HIGH stops it as it stops merge. Pure rules:
// lib/__tests__/reviewGateHoles.test.ts.
describe('set done runs the review gate', () => {
  it('a bound HIGH stops set done, with the finding registered as an open item', () => {
    const p = reviewed({}, 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check');
    const s = p.run(['set', 'A', 'done']);
    expect(s.code).not.toBe(0);
    expect(s.all).toContain('A is not set done: HIGH finding');
    expect(p.find().status).toBe('review');
    expect((p.find().review_items ?? []).map((x) => [x.key, x.status])).toEqual([['reviewer#1:H1', 'open']]);
  });
});
