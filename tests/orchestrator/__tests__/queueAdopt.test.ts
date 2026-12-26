// =============================================================
// queueAdopt.test.ts: a new orchestrator session adopts tracks that are running.
//
// Locks: (1) the safe delivery signal (track-result.md with the RESULT line as the first line) goes before the heuristic in
// queue-takeover; (2) pulse and `queue.mjs deliveries` see a delivery without <task-notification>, report it as new only
// once, and `receive` makes it received; (3) `queue.mjs resume` makes the mission for a new agent on the same branch with
// prepare-track --continue, and the fix round's report (<id>-r<N>/) becomes a new delivery that receive reads.
// The smoke test runs queue.mjs against a copy of the queue in a temporary folder (QUEUE_FOLDER) and a temporary git repo
// (QUEUE_GIT) with a configured base branch other than main, as lib/__tests__/queueOrchestrator.test.ts. Never the main
// repo and never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';

type Task = Record<string, unknown> & { id: string; status: string };
type Delivery = {
  id: string;
  taskStatus: string;
  status: string;
  line: string;
  path: string;
  mtimeMs: number;
  new: boolean;
};
type Report = { path: string; folder: string; round: number; mtimeMs: number; text: string };

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  RESUME_REASONS: string[];
  deliverySignal: (t: string | null) => { status: string; line: string } | null;
  trackFolderRound: (name: string, id: string) => number | null;
  findTrackReport: (
    id: string,
    roots: (string | null | undefined)[],
  ) => {
    report: Report | null;
    handover: { path: string; mtimeMs: number } | null;
    nextRound: number;
  };
  deliveryBase: (o: object) => number;
  reportSinceStart: (o: object, r: Partial<Report> | null) => boolean;
  startedWithoutAgent: (q: object, x: { now: number; graceMin: number }) => { id: string }[];
  assessDelivery: (o: object, r: Partial<Report> | null) => Delivery | null;
  assessActive: (x: {
    status: string;
    commits?: number;
    uncommitted?: number | null;
    lastMs?: number | null;
    startedMs?: number | null;
    delivery?: Delivery | null;
    liveRun?: string | null;
    anotherBranch?: () => string | null;
  }) => string;
  deliveryLines: (l: Delivery[], now?: number) => string[];
  resumeBlock: (x: object) => string;
  resumePromptAdjust: (
    t: string,
    x: { trackId: string; branch: string; base?: string },
  ) => { text: string; swapped: number };
};
const AUT = require('../../../plugin/scripts/orchestrator/lib/autonomy.js') as { writeState: (folder: string, entries: object[]) => void };
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES =
  'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});
const tmp = () => {
  const m = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-adopt-'));
  temporary.push(m);
  return m;
};

describe('deliverySignal', () => {
  it('accepts RESULT status=DONE|PARTIAL as the first non-empty line, also with markdown decoration', () => {
    expect(L.deliverySignal(`${RES}\n\n# Report`)).toEqual({ status: 'DONE', line: RES });
    expect(L.deliverySignal('\n\n`RESULT status=partial branch=queue/A`\n')?.status).toBe('PARTIAL');
    expect(L.deliverySignal(`# ${RES}`)?.status).toBe('DONE');
  });
  it('rejects half written reports, the line further down and an unknown status', () => {
    expect(L.deliverySignal('')).toBeNull();
    expect(L.deliverySignal(null)).toBeNull();
    expect(L.deliverySignal(`# Report\n${RES}`)).toBeNull();
    expect(L.deliverySignal('RESULT status=ONGOING branch=queue/A')).toBeNull();
    expect(L.deliverySignal('RESULT branch=queue/A')).toBeNull();
  });
});

describe('trackFolderRound and findTrackReport', () => {
  it('knows <id> and <id>-r<N>, not the folders of other tracks', () => {
    expect(L.trackFolderRound('A', 'A')).toBe(0);
    expect(L.trackFolderRound('A-r2', 'A')).toBe(2);
    expect(L.trackFolderRound('AB', 'A')).toBeNull();
    expect(L.trackFolderRound('A-rx', 'A')).toBeNull();
    expect(L.trackFolderRound('rev-A', 'A')).toBeNull();
  });

  it('gives the newest report across roots and rounds, and the next free round', () => {
    const r1 = tmp();
    const r2 = tmp();
    fs.mkdirSync(path.join(r1, 'A'));
    fs.writeFileSync(path.join(r1, 'A', 'track-result.md'), `${RES}\nround 0`);
    fs.writeFileSync(path.join(r1, 'A', 'handover.md'), 'remaining');
    fs.mkdirSync(path.join(r2, 'A-r1'));
    fs.writeFileSync(path.join(r2, 'A-r1', 'track-result.md'), `${RES}\nround 1`);
    fs.writeFileSync(path.join(r2, 'prompt-A-r2.md'), 'prompt');
    fs.mkdirSync(path.join(r2, 'AB'));
    fs.writeFileSync(path.join(r2, 'AB', 'track-result.md'), RES);
    const later = Date.now() / 1000 + 120;
    fs.utimesSync(path.join(r2, 'A-r1', 'track-result.md'), later, later);
    const f = L.findTrackReport('A', [r1, r2, r1, null, path.join(r1, 'does-not-exist')]);
    expect(f.report?.round).toBe(1);
    expect(f.report?.text).toContain('round 1');
    expect(f.handover?.path).toBe(path.join(r1, 'A', 'handover.md'));
    expect(f.nextRound).toBe(3); // prompt-A-r2.md already exists
    expect(L.findTrackReport('Z', [r1]).report).toBeNull();
    expect(L.findTrackReport('Z', [r1]).nextRound).toBe(1);
  });
});

describe('assessDelivery and assessActive', () => {
  const started = '2026-10-30T10:00:00.000Z';
  const t = (iso: string) => Date.parse(iso);
  const report = (iso: string, text = RES) => ({ path: 'x', mtimeMs: t(iso), text });

  it('a report after the start is a new delivery; one from before the start or before receive does not count', () => {
    const o = { id: 'A', status: 'running', started };
    expect(L.assessDelivery(o, report('2026-10-30T11:00:00Z'))).toMatchObject({
      id: 'A',
      status: 'DONE',
      new: true,
    });
    expect(L.assessDelivery(o, report('2026-10-30T09:00:00Z'))).toBeNull();
    expect(L.assessDelivery(o, report('2026-10-30T11:00:00Z', '# half written'))).toBeNull();
    expect(L.assessDelivery(o, null)).toBeNull();
    const received = { ...o, status: 'review', report_received: t('2026-10-30T11:00:00Z') };
    expect(L.assessDelivery(received, report('2026-10-30T11:00:00Z'))).toBeNull();
    // The fix round: a newer report after the receive is a new delivery.
    expect(L.assessDelivery(received, report('2026-10-30T12:00:00Z'))?.new).toBe(true);
    // delivered (set by receive) counts as the baseline for older tasks without report_received.
    const delivered = { ...o, status: 'review', delivered: '2026-10-30T11:30:00Z' };
    expect(L.assessDelivery(delivered, report('2026-10-30T11:00:00Z'))).toBeNull();
    expect(L.deliveryBase({})).toBe(0);
  });

  it('a report from before the last resume is no delivery; one the new agent writes after it is (RESUME-STALE-REPORT-1)', () => {
    const o = { id: 'A', status: 'running', started, resumed: [{ round: 1, time: '2026-10-30T11:30:00Z' }] };
    expect(L.assessDelivery(o, report('2026-10-30T11:00:00Z'))).toBeNull();
    // The same file, written again by the new agent.
    expect(L.assessDelivery(o, report('2026-10-30T12:00:00Z'))).toMatchObject({ id: 'A', status: 'DONE', new: true });
    // Several resumes: the latest one counts, also when it is not the last in the list.
    for (const times of [['2026-10-30T10:30:00Z', '2026-10-30T11:30:00Z'], ['2026-10-30T11:30:00Z', '2026-10-30T10:30:00Z']]) {
      expect(L.deliveryBase({ ...o, resumed: times.map((time) => ({ time })) })).toBe(t('2026-10-30T11:30:00Z'));
    }
  });

  it('a task that was never resumed, or whose resume time cannot be read, keeps the base it had (RESUME-STALE-REPORT-1)', () => {
    for (const resumed of [undefined, null, [], 'x', {}, [null, {}, { time: null }, { time: 'not a date' }]]) {
      const o = { id: 'A', status: 'running', started, resumed };
      expect(L.deliveryBase(o), JSON.stringify(resumed)).toBe(t(started));
      expect(L.assessDelivery(o, report('2026-10-30T11:00:00Z'))?.new, JSON.stringify(resumed)).toBe(true);
    }
  });

  it('a report from before the last resume does not turn the SILENT watch off, and NO AGENT counts from the resume (RESUME-STALE-REPORT-1)', () => {
    // A continued round: the attempt has ended and no new one is open.
    const o = { id: 'A', status: 'running', branch: 'queue/A', started, attempts: [{ id: 'a1', state: 'ended' }], resumed: [{ round: 1, mode: 'continue', time: '2026-10-30T11:30:00Z' }] };
    expect(L.reportSinceStart(o, report('2026-10-30T11:00:00Z'))).toBe(false);
    expect(L.reportSinceStart(o, report('2026-10-30T12:00:00Z'))).toBe(true);
    expect(L.reportSinceStart({ ...o, resumed: undefined }, report('2026-10-30T11:00:00Z'))).toBe(true);
    const noAgent = (now: string) => L.startedWithoutAgent({ tasks: [o] }, { now: t(now), graceMin: 15 }).map((x) => x.id);
    expect(noAgent('2026-10-30T11:40:00Z')).toEqual([]);
    expect(noAgent('2026-10-30T11:46:00Z')).toEqual(['A']);
  });

  it('reported by a pulse (report_seen) is no longer new, but still a delivery', () => {
    const o = { id: 'A', status: 'running', started, report_seen: t('2026-10-30T11:00:00Z') };
    const l = L.assessDelivery(o, report('2026-10-30T11:00:00Z'));
    expect(l?.new).toBe(false);
    const lines = L.deliveryLines([l!], t('2026-10-30T11:10:00Z'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Report waiting, not received: A \(DONE\) \(.*deliveries\)$/);
    const fresh = L.deliveryLines([{ ...l!, new: true }], t('2026-10-30T11:10:00Z'));
    expect(fresh[0]).toMatch(/^NEW DELIVERY \(track-result.md\): A DONE, written 10 min ago/);
    expect(fresh[0]).toMatch(/receive A$/);
    expect(L.deliveryLines([])).toEqual([]);
  });

  it('the signal goes before the heuristic; the heuristic is the fallback', () => {
    const del = L.assessDelivery(
      { id: 'A', status: 'running', started },
      report('2026-10-30T11:00:00Z', 'RESULT status=PARTIAL branch=queue/A'),
    );
    // The signal beats "uncommitted in worktree" and "last commit 2 min ago".
    expect(
      L.assessActive({ status: 'running', commits: 2, uncommitted: 3, lastMs: 120_000, delivery: del }),
    ).toBe('DELIVERED (track-result.md PARTIAL)');
    expect(L.assessActive({ status: 'review', commits: 2, delivery: del })).toBe(
      'DELIVERED (track-result.md PARTIAL, new round after receive)',
    );
    // TAKEOVER-LIVE-RUN-1: without a report quiet is not delivered (a long run can be under way), and a live run says so.
    const quiet = { status: 'running', commits: 2, uncommitted: 0, lastMs: 21 * 60_000 };
    expect(L.assessActive(quiet)).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
    expect(L.assessActive({ ...quiet, liveRun: 'gates --precheck' })).toBe('WORKING (live run: gates --precheck)');
    expect(L.assessActive({ ...quiet, commits: 0, startedMs: 2 * 3_600_000, liveRun: 'gates' })).toBe('WORKING (live run: gates)');
    // The report still goes first.
    expect(L.assessActive({ ...quiet, liveRun: 'gates', delivery: del })).toBe('DELIVERED (track-result.md PARTIAL)');
    expect(L.assessActive({ status: 'running', commits: 2, uncommitted: 0, lastMs: 60_000 })).toBe(
      'UNCERTAIN',
    );
    expect(L.assessActive({ status: 'review', commits: 1 })).toBe('DELIVERED (review)');
    // No agent took the round: the commits are from an earlier one.
    expect(L.assessActive({ status: 'review', commits: 1, noAgent: { prepared: true, round: 2 } })).toBe(
      'NO AGENT (round 2 prepared, never started)',
    );
    expect(L.assessActive({ status: 'running', commits: 0, noAgent: {} })).toBe('NO AGENT');
    expect(L.assessActive({ status: 'review', commits: 0 })).toBe('UNCERTAIN (review without commits)');
    expect(L.assessActive({ status: 'running', commits: 0, startedMs: 2 * 3_600_000 })).toBe('EMPTY');
    expect(
      L.assessActive({
        status: 'running',
        commits: 0,
        startedMs: 2 * 3_600_000,
        anotherBranch: () => 'abc1234',
      }),
    ).toBe('UNCERTAIN (commit abc1234 mentions the id on another branch)');
    expect(L.assessActive({ status: 'running', commits: 1, uncommitted: 2, lastMs: 1 })).toBe(
      'UNCERTAIN (uncommitted in worktree)',
    );
    // anotherBranch is only called in the EMPTY branch (git log --all is expensive).
    let called = 0;
    L.assessActive({ status: 'running', commits: 1, anotherBranch: () => String(++called) });
    expect(called).toBe(0);
  });
});

describe('queue-takeover.mjs: a quiet track with a live run (TAKEOVER-LIVE-RUN-1)', () => {
  it('is WORKING while its run lives, UNCERTAIN when the run is another track\'s or over', () => {
    const folder = tmp();
    const repo = path.join(folder, 'repo');
    const tree = path.join(folder, 'tree');
    copyRepoWithWorktree(repo, tree, { extraBranch: { name: 'queue/A', files: { 'a.txt': 'a\n' }, message: 'feat: A' } });
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const g = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-C', cwd, ...ID, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: cleanGitEnv({ GIT_AUTHOR_DATE: hourAgo, GIT_COMMITTER_DATE: hourAgo }),
      });
    g(tree, 'commit', '-q', '--allow-empty', '-m', 'feat: A');
    const started = new Date(Date.now() - 2 * 3_600_000).toISOString();
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: started, limits: {}, resolved: [], tasks: [{ id: 'A', title: 'A', class: 'K', status: 'running', started, branch: 'queue/A', depends_on: [], waiting_on: [], owned_files: [] }] }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: repo,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    };
    delete env.QUEUE_SCRATCHPAD;
    const assessment = () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), '--json'], { encoding: 'utf8', env, cwd: repo });
      expect(r.stderr).toBe('');
      return (JSON.parse(r.stdout) as { activeOnes: { assessment: string }[] }).activeOnes[0].assessment;
    };
    // A run as lib/waitMode.js keeps it: the meta file and the runner's pid (this test process is alive).
    const runs = path.join(folder, 'runs');
    // No runs folder, or one that cannot be read (a file in its place): no live run is known, so UNCERTAIN.
    expect(assessment()).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
    fs.writeFileSync(runs, 'a file, not a folder');
    expect(assessment()).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
    fs.rmSync(runs);
    fs.mkdirSync(runs);
    const meta = (cwd: string, args = ['--precheck'], command = 'gates') =>
      fs.writeFileSync(
        path.join(runs, 'gates-abc123.json'),
        JSON.stringify({ command, args, what: `${command} ${args.join(' ')}`, cwd, startedAt: new Date().toISOString() }),
      );
    fs.writeFileSync(path.join(runs, 'gates-abc123.pid'), String(process.pid));
    meta(tree);
    expect(assessment()).toBe('WORKING (live run: gates --precheck)');
    meta(repo);
    expect(assessment()).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
    // A run outside the track's worktree is the track's when its arguments name it: a receive of A, not one of AB.
    meta(repo, ['A'], 'receive');
    expect(assessment()).toBe('WORKING (live run: receive A)');
    meta(repo, ['AB'], 'receive');
    expect(assessment()).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
    meta(tree);
    fs.writeFileSync(path.join(runs, 'gates-abc123.done.json'), JSON.stringify({ exit: 0 }));
    expect(assessment()).toBe('UNCERTAIN (no report: commits, clean, quiet for 20 min)');
  }, 60_000);
});

describe('queue-takeover.mjs: commits git could not count', () => {
  // e2e-ok: the count is a git call of the script itself, so only the script shows what a failed one gives.
  it('says so, and never reads them as no commits', () => {
    const folder = tmp();
    const repo = path.join(folder, 'repo');
    copyRepoWithWorktree(repo, path.join(folder, 'tree'), { extraBranch: { name: 'queue/A', files: { 'a.txt': 'a\n' }, message: 'feat: A' } });
    const long = new Date(Date.now() - 100 * 3_600_000).toISOString();
    const row = { class: 'K', branch: 'queue/A', depends_on: [], waiting_on: [], owned_files: [] };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        created: long,
        limits: {},
        resolved: [],
        tasks: [
          { ...row, id: 'A', title: 'A', status: 'review', started: long },
          { ...row, id: 'B', title: 'B', status: 'picked', picked_at: long, picked_by: 'x' },
        ],
      }),
    );
    // The base branch is not there, so rev-list fails for a branch that is.
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'gone' }));
    const env = cleanGitEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: repo,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    });
    const takeover = (...args: string[]) =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), ...args], { encoding: 'utf8', env, cwd: repo, windowsHide: true }).stdout;
    const text = takeover();
    expect(text).toMatch(/^ {2}A .* commits not counted, last .*UNCERTAIN \(review, commits not counted\)$/m);
    expect(text).toMatch(/^ {2}B .*picked 4 d.* ago, commits not counted$/m);
    expect(text).not.toContain('OLD (over 72 h');
  }, 60_000);
});

/** A reviewer that ended: its row in the time log and its transcript, as the client writes them. */
function reviewerEnded(folder: string, task: string, agent: string, type: string, time: string, message: string) {
  fs.appendFileSync(
    path.join(folder, 'times.jsonl'),
    `${JSON.stringify({ time, wave: 'queue', track: task, event: 'done', agent_id: agent, agent_type: type, tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' })}\n`,
  );
  const dir = path.join(folder, 'transcripts', 'sess-1', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const user = { type: 'user', timestamp: time, message: { role: 'user', content: message } };
  const answer = {
    type: 'assistant',
    timestamp: time,
    message: { id: `m-${agent}`, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'FINDINGS H=0 M=0 L=0' }], usage: { input_tokens: 1, output_tokens: 1 } },
  };
  fs.writeFileSync(path.join(dir, `agent-${agent}.jsonl`), `${JSON.stringify(user)}\n${JSON.stringify(answer)}\n`);
}

describe('a cut-off session is picked up by name (RESUME-NAMES-1)', () => {
  it('takeover and pulse-check name the cut-off merge with its command, and the reviewer that has not reported', () => {
    const folder = tmp();
    const repo = path.join(folder, 'repo');
    copyRepoWithWorktree(repo, path.join(folder, 'tree'), { extraBranch: { name: 'queue/B', files: { 'b.txt': 'b\n' }, message: 'feat: B' } });
    const g = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() }).trim();
    g('switch', '-q', '-c', 'queue/A');
    g('commit', '-q', '--allow-empty', '-m', 'feat: A');
    const tipA = g('rev-parse', 'HEAD');
    g('switch', '-q', 'main');
    g('merge', '-q', '--no-ff', '-m', "Merge branch 'queue/A'", 'queue/A');
    const tipB = g('rev-parse', 'queue/B');

    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const pkg = path.join(folder, 'rev-B');
    fs.mkdirSync(pkg);
    for (const type of ['reviewer', 'reviewer-tests']) fs.writeFileSync(path.join(pkg, `reviewer-${type}.md`), 'review\n');
    const common = { class: 'K', domain: 'd', mission: 'Do it.', status: 'review', started: ago(120) };
    const review = { review_package: pkg, review_reviewers: ['reviewer', 'reviewer-tests'], review_at: ago(60), review_sha: tipB, t_receive: ago(60) };
    const seed = (more: object = {}) =>
      seedQueue(folder, {
        projects: {},
        tasks: [
          { ...common, id: 'A', title: 'A', branch: 'queue/A' },
          { ...common, id: 'B', title: 'B', branch: 'queue/B', ...review, ...more },
        ],
      });
    seed();
    // The state file a killed merge leaves (lib/mergeLock.js): no stop, no lock held.
    fs.writeFileSync(
      path.join(folder, 'merge-state-A.json'),
      JSON.stringify({ task: 'A', branch: 'queue/A', base: 'main', track_tip: tipA, plan: ['merge', 'gates', 'done'], steps_done: ['merge', 'gates'], current: 'done', started: ago(60), pid: 1 }),
    );
    const binding = `Review binding: commit ${tipB}, review round 1`;
    reviewerEnded(folder, 'B', 'rev0', 'reviewer', ago(50), `Your review task is in ${path.join(pkg, 'reviewer-reviewer.md')}: read it first. ${binding}`);

    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    const env: NodeJS.ProcessEnv = {
      ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    };
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const run = (script: string, ...args: string[]) =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', script), ...args], { encoding: 'utf8', env, cwd: repo });

    const logBefore = fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8');
    const t = run('queue-takeover.mjs');
    expect(t.stderr).toBe('');
    expect(t.stdout).toMatch(/→ MERGE CUT OFF in the step done\n\s+MERGE CUT OFF A: .*steps done: merge, gates\).*Next: \S.* merge A --resume\n/);
    expect(t.stdout).toContain('1 of 2 reviewers reported, missing reviewer-tests');
    const missing = t.stdout.split('\n').find((l) => l.includes('REVIEW MISSING B: ')) ?? '';
    // The first message a new reviewer needs, so the merge counts its report.
    expect(missing).toContain(path.join(pkg, 'reviewer-reviewer-tests.md'));
    expect(missing).toContain(binding);
    expect(missing).not.toContain('reviewer-reviewer.md');
    expect(fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8')).toBe(logBefore); // takeover writes nothing

    const p = run('queue.mjs', 'pulse-check');
    expect(p.stdout).toMatch(/^MERGE CUT OFF A: .* merge A --resume$/m);
    expect(p.stdout).toMatch(/^REVIEW MISSING B: 1 of 2 reviewers reported; no report that counts from reviewer-tests\. /m);
    expect(p.status).toBe(13);

    // receive again on the same commit: the reviewer this project's receive chooses (no gates: the light one) has reported.
    seed({ review_reviewers: ['reviewer-light'], scratchpad: folder });
    fs.mkdirSync(path.join(folder, 'B'));
    fs.writeFileSync(path.join(folder, 'B', 'track-result.md'), `${RES.replace('queue/A', 'queue/B')}\n`);
    reviewerEnded(folder, 'B', 'rev1', 'reviewer-light', ago(40), `Your review task is in ${path.join(pkg, 'reviewer-reviewer-light.md')}: read it first. ${binding}`);
    const r = run('queue.mjs', 'receive', 'B');
    expect(r.stdout).toMatch(/^ALREADY REPORTED B: reviewer-light \(this commit and round; do not start again\)\. Every reviewer has reported\.$/m);
  }, 120_000);

  // general-RV41: the wiring of the hold into the takeover, pulse-check and the event pulse (wait --pulse-step).
  it('tasks held back from merge: no action and no merge command, one display line each; a merge already in the base is finished', () => {
    const folder = tmp();
    const repo = path.join(folder, 'repo');
    copyRepoWithWorktree(repo, path.join(folder, 'tree'), { extraBranch: { name: 'queue/B', files: { 'b.txt': 'b\n' }, message: 'feat: B' } });
    const g = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() }).trim();
    const tipB = g('rev-parse', 'queue/B');
    const inBase = g('rev-parse', 'main');
    for (const id of ['A', 'C', 'D']) g('branch', `queue/${id}`, 'main');

    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const common = { class: 'K', domain: 'd', mission: 'Do it.', status: 'review', started: ago(120) };
    const received = (sha: string) => ({ review_reviewers: ['reviewer'], review_at: ago(60), review_sha: sha, t_receive: ago(60) });
    const held = { since: ago(30), reason: 'asked in chat', by: 'orch' };
    seedQueue(folder, {
      projects: {},
      extra: { merge_hold: { tasks: { A: held, B: held, C: held, D: held } } },
      tasks: [
        { ...common, id: 'A', title: 'A', branch: 'queue/A' },
        { ...common, id: 'B', title: 'B', branch: 'queue/B' },
        { ...common, id: 'C', title: 'C', branch: 'queue/C', ...received(inBase) },
        { ...common, id: 'D', title: 'D', branch: 'queue/D', review_sha: inBase, t_receive: ago(60), result: { status: 'DONE', head: inBase } },
      ],
    });
    const json = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
    // A and B: merges that were killed, A's after its commit was in the base.
    for (const [id, tip] of [['A', inBase], ['B', tipB]])
      json(`merge-state-${id}.json`, { task: id, branch: `queue/${id}`, base: 'main', track_tip: tip, plan: ['merge', 'done'], steps_done: [], current: 'merge', started: ago(60), pid: 1 });
    // C: every report is in, with no finding.
    json('report-join.json', {
      records: {
        x: {
          task: 'C', round: 1, sha: inBase, chosen: ['reviewer'], arrived: [{ agent: 'r1', type: 'reviewer', at: ago(20) }], held: [],
          given: [{ agent: 'r1', type: 'reviewer', at: ago(20), path: 'r1.jsonl', lines: [], counts: { H: 0, M: 0, L: 0 } }], updated: ago(20),
        },
      },
    });
    // D: an automatic receive that ended with no reviewer to start.
    const runs = path.join(folder, 'runs');
    fs.mkdirSync(runs);
    const receiveEnded = () => {
      AUT.writeState(folder, [{ kind: 'auto-receive', status: 'started', task_id: 'D', head_sha: inBase, run: 'receive-d1', at: ago(10) }]);
      fs.rmSync(path.join(runs, 'receive-d1.shown.json'), { force: true });
    };
    json('runs/receive-d1.json', { what: 'receive D', command: 'receive', args: ['D'], startedAt: ago(10), hardSec: 600 });
    json('runs/receive-d1.done.json', { exit: 0 });
    fs.writeFileSync(path.join(runs, 'receive-d1.out'), 'Class A: no review (docs only)\nMerge (from Bash): ravenseat merge D\n');

    json('queue.config.json', { baseBranch: 'main', autonomy: { transitions: 'safe' } });
    const env: NodeJS.ProcessEnv = {
      ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_ROOT: repo, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    };
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const run = (script: string, ...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', script), ...args], { encoding: 'utf8', env, cwd: repo });
      const lines = r.stdout.split('\n');
      const n = Number(/^(?:PULSE )?ACTION: (\d+)$/.exec(lines[0])?.[1] ?? 0);
      return { all: `${r.stdout}${r.stderr}`, items: lines.slice(1, n + 1), shown: n ? lines.slice(n + 1) : lines };
    };
    const HELD_BACK = /It is held back from automatic merge since .*asked in chat/;
    const lineOf = (lines: string[], start: string) => lines.filter((l) => l.trimStart().startsWith(start));

    const t = run('queue-takeover.mjs');
    expect(lineOf(t.all.split('\n'), 'MERGE CUT OFF B: '), t.all).toEqual([expect.stringMatching(HELD_BACK)]);
    expect(lineOf(t.all.split('\n'), 'MERGE CUT OFF A: ')).toEqual([expect.stringMatching(/ merge A --resume$/)]);

    receiveEnded();
    const p = run('queue.mjs', 'pulse-check');
    expect(lineOf(p.items, 'MERGE CUT OFF A: '), p.all).toEqual([expect.stringMatching(/ merge A --resume$/)]);
    for (const start of ['MERGE CUT OFF B: ', 'REVIEW IN C: ', 'AUTO RECEIVE D: ']) {
      expect(lineOf(p.shown, start), p.all).toEqual([expect.stringMatching(HELD_BACK)]);
      expect(lineOf(p.items, start)).toEqual([]);
    }
    expect(p.all).not.toMatch(/ merge [BCD]\b/);
    expect(p.all).not.toMatch(/^IDLE [BC]\b/m);

    receiveEnded();
    const w = run('queue.mjs', 'wait', '--pulse-step');
    expect(lineOf(w.shown, 'AUTO RECEIVE D: '), w.all).toEqual([expect.stringMatching(HELD_BACK)]);
    expect(w.all).not.toContain('REVIEW IN C');
    expect(w.all).not.toMatch(/ merge [BCD]\b/);
  }, 120_000);
});

describe('resumeBlock and resumePromptAdjust', () => {
  const o = { id: 'A', title: 'Title A', class: 'D', branch: 'queue/A', migr_block: '3600–3609' };

  it('the track block has <id>-r<N>, the same branch and block, the paths and the original mission', () => {
    const b = L.resumeBlock({
      o,
      round: 2,
      reason: 'fix',
      reportPath: 'C:\\s\\A\\track-result.md',
      handoverPath: null,
      reviewFolder: 'C:\\s\\rev-A',
      reviewFiles: ['findings-review.md'],
      findingsFile: 'C:\\s\\findings.md',
      original: '## TRACK A (Title A; class D, estimate 60 min)\n\nThe mission for A.',
    });
    expect(b.split('\n')[0]).toBe('=====A-r2=====');
    expect(b).toContain('CLASS: D');
    expect(b).toContain('BLOCK: 3600–3609');
    expect(b).toContain('BRANCH: queue/A');
    expect(b).toContain('## Fix round 2 for A');
    expect(b).toContain('C:\\s\\A\\track-result.md');
    expect(b).toContain("the reviewers' files there: findings-review.md");
    expect(b).toContain('5. The findings to fix: C:\\s\\findings.md');
    expect(b).toContain('The mission for A.');
    expect(b).toMatch(/--continue/);
    const k = L.resumeBlock({ o: { ...o, migr_block: null }, round: 1, reason: 'context' });
    expect(k).toContain('## Continuation 1 for A');
    expect(k).toContain('BLOCK: none');
    expect(k).toContain('The track has no report');
    expect(L.RESUME_REASONS).toEqual(['fix', 'context']);
  });

  it('a fix round with missionPath points to the original mission and names the gates to rerun', () => {
    const b = L.resumeBlock({
      o,
      round: 1,
      reason: 'fix',
      findingsFile: 's/findings-A-r1.md',
      original: '## TRACK A (Title A)\n\n**Ownership in the queue:** files src/a.ts',
      missionPath: 's/mission-A.md',
      gates: { quick: ['npm test'], done: null },
    });
    expect(b).toContain('## The original mission for A (short: ownership, gates and "Do NOT touch" still apply)');
    expect(b).toContain('The full mission text: s/mission-A.md (read it only when a finding needs its context).');
    expect(b).toContain('Run before you report: the test files that failed or that your fix touches');
    expect(b).toContain('`ravenseat receive` runs it once on your delivered tip');
    expect(b).not.toContain('Rerun before you report');
    expect(b).toContain('**Ownership in the queue:** files src/a.ts');
    // A continuation (context) keeps the whole original mission, as before.
    const k = L.resumeBlock({ o, round: 1, reason: 'context', original: 'The mission for A.', missionPath: 'x' });
    expect(k).toContain('## The original mission for A (reference; ownership, gates and "Do NOT touch" still apply)');
    expect(k).not.toContain('Rerun before you report');
  });

  it('adds --continue to the setup call and swaps checkout -B for git switch, once', () => {
    const common =
      '**Setup (first call):** `ravenseat prepare-track A-r1 --branch queue/A --scratchpad\n"s"`\n' +
      '**Git:** `prepare-track` runs `git checkout -B queue/A develop`; HEAD must be abc.';
    const j = L.resumePromptAdjust(common, { trackId: 'A-r1', branch: 'queue/A', base: 'develop' });
    expect(j.swapped).toBe(2);
    expect(j.text).toContain('prepare-track A-r1 --branch queue/A --continue --scratchpad\n');
    expect(j.text).toContain('`prepare-track --continue` runs `git switch queue/A` (without reset)');
    expect(j.text).not.toContain('checkout -B queue/A develop`;');
    // Idempotent: a new adjustment does not add another --continue.
    expect(
      L.resumePromptAdjust(j.text, { trackId: 'A-r1', branch: 'queue/A', base: 'develop' }).swapped,
    ).toBe(0);
  });
});

describe('queue.mjs: pulse, deliveries, receive and resume against a temporary queue', () => {
  it('sees the delivery without a notification, reports it once, and the fix round becomes a new delivery', () => {
    const folder = tmp();
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: cleanGitEnv(),
      }).trim();
    // A configured base branch other than main: the prompts must use it.
    g(['init', '-q', '-b', 'develop']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    g(['switch', '-q', '-c', 'queue/A']);
    fs.mkdirSync(path.join(repo, 'lib'));
    fs.writeFileSync(path.join(repo, 'lib', 'A.ts'), 'export const a = 1;\n');
    g(['add', '--', 'lib/A.ts']);
    g(['commit', '-q', '-m', 'feat: A']);
    g(['switch', '-q', 'develop']);
    const task: Task = {
      id: 'A',
      title: 'Task A',
      domain: 'dom-A',
      class: 'K',
      status: 'running',
      mission: 'The mission for A.',
      value: 5,
      content_min: 60,
      migr_tens: 0,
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
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
    // The mission template (resume builds the prompt from the common part) is read from the root.
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(
      path.join(ROOT, 'docs', 'mission-template.md'),
      path.join(folder, 'docs', 'mission-template.md'),
    );
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    } as NodeJS.ProcessEnv;
    // The task's saved scratchpad must be used (an adopted task), not one from the environment.
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const run = (...args: string[]) => {
      const r = spawnSync(
        process.execPath,
        [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args],
        { encoding: 'utf8', env },
      );
      return { code: r.status, out: r.stdout, error: r.stderr };
    };
    const find = () =>
      (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] })
        .tasks[0];
    const deliveries = () => JSON.parse(run('deliveries', '--json').out) as Delivery[];

    // No report yet: nothing to report.
    expect(deliveries()).toEqual([]);
    expect(run('orchestrator', 'pulse', '--session', 'new-session').out).not.toMatch(
      /DELIVERY|Report waiting/,
    );

    // The track delivers (the old session gets the notification; the new one only sees the file).
    fs.mkdirSync(path.join(scratch, 'A'));
    fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `${RES}\n\n# Report A\n`);
    expect(deliveries()).toMatchObject([{ id: 'A', status: 'DONE', new: true }]);
    const p1 = run('orchestrator', 'pulse', '--session', 'new-session');
    expect(p1.out).toMatch(/NEW DELIVERY \(track-result.md\): A DONE/);
    expect(find().report_seen).toBeGreaterThan(0);
    // Second pulse: no longer new, but still not received.
    const p2 = run('orchestrator', 'pulse', '--session', 'new-session');
    expect(p2.out).not.toMatch(/NEW DELIVERY/);
    expect(p2.out).toContain('Report waiting, not received: A (DONE)');

    // receive (the task's scratchpad is used without --scratchpad): review, the report is read and no longer a delivery.
    const m = run('receive', 'A');
    expect(m.error).toBe('');
    expect(m.code).toBe(0);
    expect(m.out).toContain(RES);
    expect(find()).toMatchObject({ status: 'review' });
    expect(find().report_received).toBeGreaterThan(0);
    // No label that needs QA evidence (config().qa.evidenceLabels): no evidence warning.
    expect(m.out).not.toMatch(/EVIDENCE/);
    expect(fs.readFileSync(path.join(scratch, 'rev-A', 'trackReport.md'), 'utf8')).toContain(
      '# Report A',
    );
    expect(deliveries()).toEqual([]);

    // resume: an unknown reason and an unknown task are refused.
    expect(run('resume', 'A', '--reason', 'nonsense').code).toBe(1);
    expect(run('resume', 'Z').code).toBe(1);
    fs.writeFileSync(path.join(scratch, 'findings.md'), 'FINDINGS H=1 M=0 L=0');
    const res = run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings.md'));
    expect(res.error).toBe('');
    expect(res.code).toBe(0);
    expect(res.out).toContain('RESUME A-r1 (fix)');
    expect(res.out).not.toContain('WARNING');
    expect(res.out).toMatch(/subagent_type (ravenseat:)?track,/);
    const prompt = fs.readFileSync(path.join(scratch, 'prompt-A-r1.md'), 'utf8');
    expect(prompt).toContain('prepare-track A-r1 --branch queue/A --continue');
    expect(prompt).toContain('`prepare-track --continue` runs `git switch queue/A` (without reset)');
    expect(prompt).not.toMatch(/git checkout -B queue\/A develop`;/);
    expect(prompt).toContain('## Fix round 1 for A');
    expect(prompt).toContain('git log --oneline develop..queue/A');
    expect(prompt).toContain(path.join(scratch, 'A', 'track-result.md'));
    expect(prompt).toContain(path.join(scratch, 'rev-A'));
    // The findings are copied to the round's own file (the next receive removes the review package they may sit in).
    expect(prompt).toContain(path.join(scratch, 'findings-A-r1.md'));
    expect(fs.readFileSync(path.join(scratch, 'findings-A-r1.md'), 'utf8')).toBe('FINDINGS H=1 M=0 L=0');
    // The fix round's mission is short: the ownership and a pointer to the original mission, not its text.
    expect(prompt).not.toContain('The mission for A.');
    expect(prompt).toContain(path.join(scratch, 'mission-A.md'));
    expect(fs.readFileSync(path.join(scratch, 'mission-A.md'), 'utf8')).toContain('The mission for A.');
    expect(find().resumed).toMatchObject([{ round: 1, reason: 'fix' }]);
    // The next resume gets the next round (prompt-A-r1.md exists).
    expect(run('resume', 'A', '--reason', 'context').out).toContain('RESUME A-r2 (context)');

    // The fix round delivers in its own folder: a new delivery, and receive reads it.
    fs.mkdirSync(path.join(scratch, 'A-r1'));
    const r1 = path.join(scratch, 'A-r1', 'track-result.md');
    fs.writeFileSync(r1, `${RES}\nEVIDENCE test=src/a.test.ts\n\n# Fix round 1\n`);
    const later = Date.now() / 1000 + 120;
    fs.utimesSync(r1, later, later);
    expect(deliveries()).toMatchObject([{ id: 'A', taskStatus: 'review', new: true, path: r1 }]);
    const m2 = run('receive', 'A');
    expect(m2.code).toBe(0);
    expect(fs.readFileSync(path.join(scratch, 'rev-A', 'trackReport.md'), 'utf8')).toContain(
      '# Fix round 1',
    );
    // The EVIDENCE line in track-result.md is stored on the task (QA evidence).
    expect(m2.out).toContain('QA evidence: test src/a.test.ts');
    expect((find() as unknown as { evidence: unknown }).evidence).toEqual({
      type: 'test',
      ref: ['src/a.test.ts'],
    });
    expect(deliveries()).toEqual([]);
  }, 120_000); // 15 CLI starts: about 50 s on a busy machine, too near the default 60 s
});
