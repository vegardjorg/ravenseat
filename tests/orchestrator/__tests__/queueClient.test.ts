// =============================================================
// queueClient.test.ts: a task for another client (here codex) is never started as an agent of the orchestrator
// (CX-0a, owner 06.12), and `pick` prints the command that runs it by hand (CX-0b).
//
// Locks: (1) add takes `client` and the alias `runner` (stored as client) and refuses an unknown one with the known list;
// edit changes it, info shows it; (2) next leaves a codex task out and prints WAITING FOR CLIENT with the pick command;
// client.waitingLine false hides that line; (3) start refuses it, also with --force, and leaves it waiting; (4) fill
// starts the default task and never writes an agent line, prompt or fill entry for the codex task; fill --ids refuses
// it; (5) pick prints the codex command with the read-only sandbox and make-queue-common --client codex; (6) CLW-1: pick
// reserves a fresh attempt (base, own report folder) and names it in the line; receive refuses another attempt's report;
// (7) HOST-WORK-1: a detached builder run, from the launch plan to what `ravenseat wait` says, and stopping one.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function setup(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-client-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnvNoGit() }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  const queueFile = path.join(folder, 'queue.json');
  seedQueue(path.dirname(queueFile), { projects: {}, extra: { next_migr: 3600 }, now: '2026-01-01T00:00:00.000Z' });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config }));
  const scratch = path.join(folder, 'scratch');
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const runEnv = (more: NodeJS.ProcessEnv, ...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env: { ...env, ...more },
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const run = (...args: string[]) => runEnv({}, ...args);
  const tasks = () =>
    (JSON.parse(fs.readFileSync(queueFile, 'utf8')) as { tasks: Record<string, unknown>[] }).tasks;
  const taskOf = (id: string) => tasks().find((t) => t.id === id) as Record<string, unknown>;
  /** A task's branch one commit ahead and the task in review (what receive leaves before a fix round). */
  const inReview = (id: string) => {
    g(['branch', `queue/${id}`]);
    g(['checkout', '-q', `queue/${id}`]);
    fs.writeFileSync(path.join(repo, `${id}.txt`), 'work\n');
    g(['add', '--', `${id}.txt`]);
    g(['commit', '-q', '-m', `work on ${id}`]);
    g(['checkout', '-q', 'develop']);
    const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    q.tasks.find((t: { id: string }) => t.id === id).status = 'review';
    fs.writeFileSync(queueFile, JSON.stringify(q));
  };
  return { run, runEnv, tasks, taskOf, scratch, inReview, g, repo, folder };
}

describe('setup --client codex through the real entry (setup.mjs)', () => {
  it('goes to the Codex setup, not the Antigravity package build, and the dry run writes nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-codex-'));
    temporary.push(dir);
    const repo = path.join(dir, 'repo');
    const home = path.join(dir, 'codex-home');
    fs.mkdirSync(repo);
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { env: cleanEnvNoGit() });
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'setup.mjs'), '--client', 'codex'], {
      encoding: 'utf8',
      cwd: repo,
      env: cleanEnvNoGit({ CODEX_HOME: home, QUEUE_ROOT: repo, QUEUE_FOLDER: path.join(dir, 'data') }),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Nothing written\. Add --apply/);
    expect(fs.existsSync(home)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(['repo']);
    expect(fs.readdirSync(repo)).toEqual(['.git']);
  }, 60_000);
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  mission: `The mission for ${id}.`,
  value: 6,
  content_min: 100,
  done_when: 'node -v',
  ...extra,
});

/** A queue with a codex task ranked first (value 10) and a default task. */
function twoTasks(config: Record<string, unknown> = {}) {
  const p = setup(config);
  const r = p.run('add', '--approved', '--json', JSON.stringify({ tasks: [task('CX1', { client: 'codex', value: 10 }), task('CL1')] }));
  expect(r.code, r.error + r.out).toBe(0);
  return p;
}

describe('the client field at add, edit and info', () => {
  it('add takes client and the alias runner (stored as client), and refuses an unknown one with the known list', () => {
    const p = setup();
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('A1', { client: 'codex' }))).code).toBe(0);
    expect(p.taskOf('A1').client).toBe('codex');
    const r = p.run('add', '--approved', '--json', JSON.stringify(task('A2', { runner: 'Codex' })));
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/unknown field/);
    expect(p.taskOf('A2').client).toBe('codex');
    expect(p.taskOf('A2')).not.toHaveProperty('runner');
    const bad = p.run('add', '--approved', '--json', JSON.stringify(task('A3', { client: 'nope' })));
    expect(bad.code).not.toBe(0);
    expect(bad.error + bad.out).toMatch(/unknown client "nope" \(known: claude, codex/);
    expect(p.taskOf('A3')).toBeUndefined();
  });

  it('edit sets and removes it, refuses an unknown one, and info shows it', () => {
    const p = setup();
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('E1'))).code).toBe(0);
    expect(p.run('edit', 'E1', '--json', JSON.stringify({ runner: 'codex' })).code).toBe(0);
    expect(p.taskOf('E1').client).toBe('codex');
    expect(p.run('info', 'E1').out).toMatch(/^client: codex$/m);
    const bad = p.run('edit', 'E1', '--json', JSON.stringify({ client: 'nope' }));
    expect(bad.code).not.toBe(0);
    expect(p.taskOf('E1').client).toBe('codex');
    expect(p.run('edit', 'E1', '--json', JSON.stringify({ client: null })).code).toBe(0);
    expect(p.taskOf('E1')).not.toHaveProperty('client');
  });

  it('fix round 1 L4: add and edit warn when read-only codex gets writing work, and store the task anyway', () => {
    const p = setup();
    const WARN = /WARNING: W1: client codex only runs read-only here, and class K is writing work/;
    const a = p.run('add', '--approved', '--json', JSON.stringify(task('W1', { client: 'codex' })));
    expect(a.code, a.error).toBe(0);
    expect(a.out).toMatch(WARN);
    expect(p.taskOf('W1').client).toBe('codex');
    const u = p.run('add', '--approved', '--json', JSON.stringify(task('W2', { client: 'codex', class: 'U', content_min: 30 })));
    expect(u.out).not.toMatch(/only runs read-only/);
    expect(p.run('edit', 'W1', '--json', JSON.stringify({ class: 'U' })).out).not.toMatch(/only runs read-only/);
    expect(p.run('edit', 'W1', '--json', JSON.stringify({ class: 'K' })).out).toMatch(WARN);
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('W3'))).out).not.toMatch(/only runs read-only/);
    const e = p.run('edit', 'W3', '--json', JSON.stringify({ client: 'codex' }));
    expect(e.out).toMatch(/WARNING: W3: client codex only runs read-only here, and class K is writing work/);
  });
});

describe('a codex task is never started as a Claude agent', () => {
  it('next leaves it out and says it waits for codex, with the pick command; the setting hides the line', () => {
    const p = twoTasks();
    const r = p.run('next');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/^CL1 /m);
    expect(r.out).not.toMatch(/^CX1 /m);
    expect(r.out).toContain('WAITING FOR CLIENT CX1: waiting for codex: not started as an agent here; the owner picks and runs it by hand (ravenseat pick CX1 --by "<who>" prints the command).');
    // SETTINGS-CUT-B: client.waitingLine is retired; a leftover false changes nothing.
    const still = twoTasks({ client: { waitingLine: false } }).run('next');
    expect(still.out).toContain('WAITING FOR CLIENT CX1');
  });

  it('start refuses it, also with --force, and it stays waiting', () => {
    const p = twoTasks();
    for (const args of [['start', 'CX1'], ['start', 'CX1', '--force']]) {
      const r = p.run(...args);
      expect(r.code, args.join(' ')).not.toBe(0);
      expect(r.error + r.out).toMatch(/CX1 cannot be started as an agent: waiting for codex/);
    }
    expect(p.taskOf('CX1').status).toBe('waiting');
  });

  it('fill starts only the default task: no agent line, prompt or fill entry for the codex task; --ids refuses it', () => {
    const p = twoTasks();
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.taskOf('CL1').status).toBe('running');
    expect(p.taskOf('CX1').status).toBe('waiting');
    expect(r.out).toContain('WAITING FOR CLIENT CX1');
    const agentLines = r.out.split('\n').filter((l) => /subagent_type/.test(l));
    expect(agentLines.length).toBeGreaterThan(0);
    for (const l of agentLines) expect(l).not.toContain('CX1');
    expect(fs.existsSync(path.join(p.scratch, 'prompt-CX1.md'))).toBe(false);
    const fill = JSON.parse(fs.readFileSync(path.join(p.scratch, 'queue-fill.json'), 'utf8'));
    expect(fill.track.map((x: { id: string }) => x.id)).toEqual(['CL1']);
    const ids = p.run('fill', '--ids', 'CX1', '--scratchpad', p.scratch);
    expect(ids.code).not.toBe(0);
    expect(ids.error + ids.out).toMatch(/CX1 cannot be started as an agent/);
    expect(p.taskOf('CX1').status).toBe('waiting');
  });

  // OWNER-SHELL-1: the owner's own terminal has no `ravenseat`, so pick does the CLI steps of a hand run itself.
  const worktreeOf = (p: ReturnType<typeof setup>, id: string) => path.join(p.repo, '.claude', 'worktrees', `queue-${id}`);
  const CLI_STEPS = /git worktree add|trackFile|make-queue-common|make-mission|prepare-track/;

  // e2e-ok: pick itself runs git worktree add, the mission scripts and prepare-track; only the real command shows they fit
  it('pick makes the worktree and the codex mission and prints only the codex step', () => {
    const p = twoTasks();
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.taskOf('CX1').status).toBe('picked');
    expect(r.out).not.toMatch(CLI_STEPS);
    const wt = worktreeOf(p, 'CX1');
    expect(p.g(['-C', wt, 'branch', '--show-current'])).toBe('queue/CX1');
    // prepare-track ran in it: its scratch folder is there.
    expect(fs.existsSync(path.join(p.scratch, 'CX1'))).toBe(true);
    const prompt = path.join(p.scratch, 'prompt-CX1.md');
    expect(fs.readFileSync(prompt, 'utf8')).toContain('as your final message (codex saves it as the report)');
    // CLW-1: the line names the attempt pick reserved and its base, and the report is the attempt's own.
    const step = r.out.split('\n').find((l) => l.includes('codex exec')) ?? '';
    expect(step).toMatch(/Codex, run by hand \(attempt a1 from base [0-9a-f]{40}; read-only sandbox; not an agent of this session\) \(bash or PowerShell, not cmd\): codex exec --sandbox read-only --cd /);
    for (const x of [wt, prompt, path.join(p.scratch, 'CX1', 'a1', 'track-result.md')]) expect(step).toContain(x);
    // A default task's pick is as before: the steps, no client flag, no run line, no attempt, no worktree.
    const d = p.run('pick', 'CL1', '--by', 'owner');
    expect(d.out).toMatch(CLI_STEPS);
    expect(d.out).toContain('  4. Done: orchestrator active -> ravenseat deliver CL1 (it merges).');
    expect(d.out).toMatch(/\(merge-track\.mjs queue\/CL1\).*then ravenseat set CL1 done\./);
    expect(d.out).not.toContain('--client');
    expect(d.out).not.toContain('Attempt ');
    expect(p.taskOf('CL1').attempts).toBeUndefined();
    expect(fs.existsSync(worktreeOf(p, 'CL1'))).toBe(false);
  }, 120_000);

  // e2e-ok: two real commands must agree on the default folder: pick writes there and receive reads the report from it
  it('pick for antigravity without a scratchpad writes the mission in the temp folder, where receive finds the report', () => {
    const p = setup();
    // The branch is already there at the base with no worktree (a hand run that was cleaned up): pick reuses it.
    p.g(['branch', 'queue/AG1']);
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('AG1', { client: 'antigravity' }))).code).toBe(0);
    const tmp = path.join(p.folder, 'tmp');
    fs.mkdirSync(tmp);
    const r = p.runEnv({ TEMP: tmp, TMP: tmp, TMPDIR: tmp }, 'pick', 'AG1', '--by', 'owner');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).not.toMatch(CLI_STEPS);
    expect(p.g(['-C', worktreeOf(p, 'AG1'), 'branch', '--show-current'])).toBe('queue/AG1');
    const [project] = fs.readdirSync(path.join(tmp, 'queue-track'));
    expect(project).toMatch(/^repo-[0-9a-f]{8}$/);
    const scratch = path.join(tmp, 'queue-track', project);
    const report = path.join(scratch, 'AG1', 'a1', 'track-result.md');
    const step = r.out.split('\n').find((l) => l.includes('invoke_subagent')) ?? '';
    for (const x of [worktreeOf(p, 'AG1'), path.join(scratch, 'prompt-AG1.md'), report]) expect(step).toContain(JSON.stringify(x));
    expect(fs.existsSync(path.join(scratch, 'prompt-AG1.md'))).toBe(true);
    // REVIEW-SMALL-PACK-1 (M3): only the user can open the default folder (Windows has no such mode).
    if (process.platform !== 'win32') expect(fs.statSync(scratch).mode & 0o777).toBe(0o700);
    expect(r.out).not.toContain('reuses the worktree');
    fs.writeFileSync(report, 'RESULT status=PARTIAL branch=queue/AG1 commits=0 migr=- gates=RED probe=- ownerQuestions=0 edge=- attempt=a1\n');
    const got = p.run('receive', 'AG1');
    expect(got.error + got.out).toContain('The track says: RESULT status=PARTIAL');
  }, 120_000);

  // e2e-ok: the refusal must come before the queue file is written, which only the real command shows
  it('a branch that is not at the attempt base stops the pick with one line and changes nothing', () => {
    const p = twoTasks();
    p.g(['branch', 'queue/CX1']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'the base moves on']);
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code).not.toBe(0);
    expect((r.error + r.out).trim()).toMatch(/^CX1 is not picked: branch queue\/CX1 is at [0-9a-f]{8}, not at the base [0-9a-f]{8} .*$/);
    expect(p.taskOf('CX1').status).toBe('waiting');
    expect(fs.existsSync(worktreeOf(p, 'CX1'))).toBe(false);
  });

  // e2e-ok: the check reads git's real worktree list, and the refusal must leave the queue file as it was
  it('a folder in the way that is no worktree of the branch stops the pick with one line', () => {
    const p = twoTasks();
    fs.mkdirSync(worktreeOf(p, 'CX1'), { recursive: true });
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code).not.toBe(0);
    expect((r.error + r.out).trim()).toMatch(/^CX1 is not picked: .*queue-CX1 exists but is not the worktree of queue\/CX1.*$/);
    expect(p.taskOf('CX1').status).toBe('waiting');
  });

  // e2e-ok: REVIEW-SMALL-PACK-1 (M3): the warning comes from git's real status of a real worktree, and pick must still finish
  it('a reused worktree with uncommitted changes gives one warning line and the pick goes on', () => {
    const p = twoTasks();
    const wt = worktreeOf(p, 'CX1');
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', wt]);
    fs.writeFileSync(path.join(wt, 'left-over.txt'), 'old edits\n');
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out.match(/^WARNING: CX1 reuses the worktree .*queue-CX1, which has uncommitted changes, which the new run starts with\.$/gm)).toHaveLength(1);
    expect(r.out).toContain('codex exec');
    expect(fs.existsSync(path.join(wt, 'left-over.txt'))).toBe(true);
  }, 120_000);

  // e2e-ok: the failing status is git's own, on a real worktree whose index is broken
  it('a reused worktree git cannot read gives a warning that says so', () => {
    const p = twoTasks();
    const wt = worktreeOf(p, 'CX1');
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', wt]);
    fs.writeFileSync(p.g(['-C', wt, 'rev-parse', '--path-format=absolute', '--git-path', 'index']), 'broken');
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.out.match(/^WARNING: CX1 reuses the worktree .*queue-CX1, which could not be checked for uncommitted changes\.$/gm)).toHaveLength(1);
  }, 120_000);

  // e2e-ok: the error text comes from the real prepare-track process, and the worktree it leaves is a real one
  it('a failing prepare-track leaves the worktree and prints its exact error', () => {
    const p = twoTasks();
    // prepare-track makes the folder <scratch>/CX1; a file in that place makes it fail.
    fs.mkdirSync(p.scratch, { recursive: true });
    fs.writeFileSync(path.join(p.scratch, 'CX1'), 'a file, not a folder');
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code).not.toBe(0);
    expect(r.error).toMatch(/CX1 is picked, but prepare-track failed; the worktree .*queue-CX1 is left as it is/);
    expect(r.error).toMatch(/EEXIST|ENOTDIR/);
    expect(r.out).not.toContain('codex exec');
    expect(fs.existsSync(path.join(worktreeOf(p, 'CX1'), 'README.md'))).toBe(true);
  }, 120_000);

  // e2e-ok: the one run of both rows through the real doctor; the row texts are unit tests in clientPresence.test.ts
  it('doctor names the command for your own terminal, and says when a client is installed but not on this PATH', () => {
    const p = twoTasks();
    const doctor = (env: NodeJS.ProcessEnv) => p.runEnv({ QUEUE_DOCTOR_CHECKS: 'terminal,clients', ...env }, 'doctor');
    const bin = path.join(p.folder, 'bin');
    fs.mkdirSync(bin);
    for (const f of ['codex', 'codex.cmd']) fs.writeFileSync(path.join(bin, f), '');
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const r = doctor({ [key]: `${bin}${path.delimiter}${process.env[key]}` });
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain(`node "${path.join(ROOT, 'scripts', 'orchestrator', 'ravenseat.mjs')}" <command>`);
    expect(r.out).toMatch(/^OK +clients +codex is on PATH/m);
    expect(r.out).not.toContain('antigravity');
  });

  it('CLW-1: pick reserves a fresh attempt with base and report folder; receive refuses a report from another attempt', () => {
    type Attempt = { id: string; client: string; state: string; outcome?: string; base_sha: string; artifacts: { report: string } };
    const p = twoTasks();
    const head = p.g(['rev-parse', 'develop']);
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    const first = p.taskOf('CX1').attempts as Attempt[];
    const report1 = path.join(p.scratch, 'CX1', 'a1', 'track-result.md');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ id: 'a1', client: 'codex', state: 'reserved', base_sha: head });
    expect(first[0].artifacts.report).toBe(report1);
    expect(fs.existsSync(path.dirname(report1))).toBe(true);
    expect(r.out).toContain(`Attempt a1 reserved for the hand run (base ${head}, report ${report1}).`);
    expect(r.out).toContain('Add attempt=a1 to the RESULT line.');
    // Release and pick again: a new hand run is a new attempt, and the first reservation is closed.
    const rel = p.run('release', 'CX1');
    expect(rel.code, rel.error + rel.out).toBe(0);
    const again = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(again.code, again.error + again.out).toBe(0);
    const second = p.taskOf('CX1').attempts as Attempt[];
    expect(second.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([['a1', 'ended', 'superseded'], ['a2', 'reserved', null]]);
    const report2 = path.join(p.scratch, 'CX1', 'a2', 'track-result.md');
    expect(again.out).toContain(report2);
    // Receive: a report in a2's folder that names a1 is refused before anything is recorded; one naming a2 is read.
    // (The second pick reused the first one's worktree and branch queue/CX1, still at the base.)
    const line = (n: string) => `RESULT status=PARTIAL branch=queue/CX1 commits=0 migr=- gates=RED probe=- ownerQuestions=0 edge=- attempt=${n}\n`;
    fs.writeFileSync(report2, line('a1'));
    const foreign = p.run('receive', 'CX1', '--scratchpad', p.scratch);
    expect(foreign.code).not.toBe(0);
    expect(foreign.error + foreign.out).toContain(`CX1: the delivery is from another attempt (${report2} names attempt a1), not from the current attempt a2`);
    expect(foreign.error + foreign.out).not.toContain('The track says');
    fs.writeFileSync(report2, line('a2'));
    const own = p.run('receive', 'CX1', '--scratchpad', p.scratch);
    expect(own.error + own.out).toContain('The track says: RESULT status=PARTIAL');
    expect(own.error + own.out).not.toContain('another attempt');
  });

  it('CLW-1 review L1/L2: with commits on the branch, a foreign attempt is refused and the last review package stays', () => {
    const p = twoTasks();
    expect(p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch).code).toBe(0);
    expect(p.run('release', 'CX1').code).toBe(0);
    expect(p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch).code).toBe(0);
    // queue/CX1 one commit ahead of develop: receive takes the main path (a package of the diff), not the no-commit one.
    const wt = worktreeOf(p, 'CX1');
    fs.writeFileSync(path.join(wt, 'CX1.txt'), 'work\n');
    p.g(['-C', wt, 'add', '--', 'CX1.txt']);
    p.g(['-C', wt, 'commit', '-q', '-m', 'work on CX1']);
    // The package of an earlier round, which a refused delivery must leave as it was.
    const previous = path.join(p.scratch, 'rev-CX1', 'trackReply.md');
    fs.mkdirSync(path.dirname(previous), { recursive: true });
    fs.writeFileSync(previous, 'the earlier round\n');
    const report2 = path.join(p.scratch, 'CX1', 'a2', 'track-result.md');
    fs.writeFileSync(report2, 'RESULT status=DONE branch=queue/CX1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=- attempt=a1\n');
    const foreign = p.run('receive', 'CX1', '--scratchpad', p.scratch);
    expect(foreign.code).not.toBe(0);
    expect(foreign.error + foreign.out).toContain('the delivery is from another attempt');
    expect(fs.readFileSync(previous, 'utf8')).toBe('the earlier round\n');
  });
});

// cx0 follow-up (SPOR 06.12 g): a fix round (resume) writes the common protocol in the task's client wording (fix round
// 1, L2), run for real here instead of reading run.mjs; and the protocol file is named per client, so a Codex round and
// a Claude round (or fill) in the same scratchpad never share one file.
// CLIENT-LAUNCH-1 wiring in cli/run.mjs launchDescriptors (CLIENT-LAUNCH-WIRE-1, review M2): with
// clients.codex.autoLaunch on, fill launches a ready Codex U task through clients.codex.launch (an injected `node -e`
// one-liner, never a real codex) while the default task keeps its agent line; a failing launcher rolls the task back.
describe('fill launches a ready codex U task through its client when clients.codex.autoLaunch is on', () => {
  const launchSetup = (launch: string[]) => {
    const p = setup({ tracks: { launchPrepareWorktree: false }, clients: { codex: { autoLaunch: true, launch } } });
    const r = p.run('add', '--approved', '--json', JSON.stringify({ tasks: [task('CX1', { client: 'codex', class: 'U', content_min: 30, value: 10 }), task('CL1')] }));
    expect(r.code, r.error + r.out).toBe(0);
    return p;
  };

  it('launches it with clients.codex.launch; the default task keeps its agent line', () => {
    const p = launchSetup([process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED CX1 \(/m);
    expect(r.out).not.toMatch(/LAUNCHED CL1/);
    expect(r.out).not.toContain('WAITING FOR CLIENT CX1');
    const agentLines = r.out.split('\n').filter((l) => /You are track /.test(l));
    expect(agentLines.some((l) => l.includes('You are track CL1 '))).toBe(true);
    for (const l of agentLines) expect(l).not.toContain('You are track CX1 ');
    expect(p.taskOf('CX1').status).toBe('running');
    expect((p.taskOf('CX1').attempts as Record<string, unknown>[]).at(-1)).toMatchObject({ state: 'running', session_id: 'cx-1' });
    expect(p.taskOf('CL1').status).toBe('running');
  });

  // FILL-COMMON-PER-CLIENT-1: fill wrote one Claude-worded queue-common.md for every task, so the launched Codex task
  // got the Claude protocol. Now each client gets its own common file and each prompt its own client's wording.
  it('fill writes one common protocol per client, and each prompt holds its own client wording', () => {
    const CODEX = 'as your final message (codex saves it as the report)';
    const p = launchSetup([process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-3'}))"]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(fs.readFileSync(path.join(p.scratch, 'queue-common.md'), 'utf8')).not.toContain(CODEX);
    expect(fs.readFileSync(path.join(p.scratch, 'queue-common-codex.md'), 'utf8')).toContain(CODEX);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-CX1.md'), 'utf8')).toContain(CODEX);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-CL1.md'), 'utf8')).not.toContain(CODEX);
  }, 120_000);

  it('a plain start of the launchable task (no --force) writes its mission and launches it', () => {
    const p = launchSetup([process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-2'}))"]);
    const r = p.run('start', 'CX1', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED CX1 \(/m);
    expect(r.out).not.toContain('You are track CX1 ');
    expect(fs.existsSync(path.join(p.scratch, 'prompt-CX1.md'))).toBe(true);
    expect(p.taskOf('CX1').status).toBe('running');
    expect((p.taskOf('CX1').attempts as Record<string, unknown>[]).at(-1)).toMatchObject({ state: 'running', session_id: 'cx-2' });
  });

  it('a failing launcher puts it back to waiting with the attempt closed as launch-failed', () => {
    const p = launchSetup([process.execPath, '-e', 'process.exit(3)']);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code).toBe(1);
    expect(r.error + r.out).toContain('LAUNCH FAILED CX1');
    expect(p.taskOf('CX1').status).toBe('waiting');
    expect((p.taskOf('CX1').attempts as Record<string, unknown>[]).at(-1)).toMatchObject({ outcome: 'launch-failed' });
    expect(p.taskOf('CL1').status).toBe('running');
  });

  // CLIENT-AUDIT-FIX-1: the launched round end to end (the unit tests are in lib/__tests__/clientLaunch.test.ts,
  // trackLauncher.test.ts and clientEvents.test.ts).
  it('a failed launched round with no commits closes its attempt; resume launches a2 with a2\'s report path; --no-launch keeps the task running', () => {
    type Attempt = { id: string; state: string; outcome?: string; launched: { output_file: string; report_file: string } };
    const p = launchSetup([process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-4'}))"]);
    expect(p.run('fill', '--ids', 'CX1', '--scratchpad', p.scratch).code).toBe(0);
    const attempts = () => p.taskOf('CX1').attempts as Attempt[];
    p.g(['branch', 'queue/CX1']);
    const { output_file: output, report_file: report } = attempts()[0].launched;
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(output, [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.started' }, { type: 'turn.failed', error: { message: 'sandbox refused the command' } }].map((e) => JSON.stringify(e)).join('\n'));
    fs.writeFileSync(report, 'RESULT status=DONE branch=queue/CX1 commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-\n');
    const r = p.run('receive', 'CX1', '--scratchpad', p.scratch);
    expect(r.code).not.toBe(0);
    expect(r.error + r.out).toContain('Nothing to receive');
    expect(attempts()[0]).toMatchObject({ id: 'a1', state: 'ended', outcome: 'partial' });

    const resumed = p.run('resume', 'CX1', '--reason', 'context', '--scratchpad', p.scratch);
    expect(resumed.code, resumed.error + resumed.out).toBe(0);
    expect(resumed.out).toMatch(/^LAUNCHED CX1-r1 \(/m);
    const launch = JSON.parse(fs.readFileSync(path.join(p.scratch, 'launch-CX1-r1.json'), 'utf8'));
    expect(launch.report_file).toBe(path.join(p.scratch, 'CX1', 'a2', 'track-result.md'));

    expect(p.run('attempt', 'close', 'CX1', '--outcome', 'interrupted').code).toBe(0);
    const held = p.run('resume', 'CX1', '--reason', 'context', '--no-launch', '--scratchpad', p.scratch);
    expect(held.code, held.error + held.out).toBe(0);
    expect(held.error + held.out).toContain('NOT LAUNCHED CX1');
    expect(p.taskOf('CX1').status).toBe('running');
    expect(attempts().at(-1)).toMatchObject({ id: 'a3', state: 'ended', outcome: 'launch-failed' });
  }, 120_000);

  it('a writing codex task is not launched by resume, also with tracks.launch on for every track', () => {
    const p = twoTasks({ tracks: { launchPrepareWorktree: false, launch: [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-5'}))"] } });
    p.inReview('CX1');
    const r = p.run('resume', 'CX1', '--reason', 'fix', '--new-agent', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).not.toContain('LAUNCHED CX1');
    expect(fs.existsSync(path.join(p.scratch, 'launch-CX1-r1.json'))).toBe(false);
  }, 120_000);
});

describe('resume writes the common protocol per client', () => {
  const CODEX = 'as your final message (codex saves it as the report)';
  it('a codex fix round gets the codex wording in queue-common-codex.md; a default round its own file', () => {
    const p = twoTasks();
    p.inReview('CX1');
    p.inReview('CL1');
    const cx = p.run('resume', 'CX1', '--reason', 'fix', '--new-agent', '--scratchpad', p.scratch);
    expect(cx.code, cx.error + cx.out).toBe(0);
    const codexFile = path.join(p.scratch, 'queue-common-codex.md');
    const codexText = fs.readFileSync(codexFile, 'utf8');
    expect(codexText).toContain(CODEX);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-CX1-r1.md'), 'utf8')).toContain(CODEX);
    expect(fs.existsSync(path.join(p.scratch, 'queue-common.md'))).toBe(false);

    const cl = p.run('resume', 'CL1', '--reason', 'fix', '--new-agent', '--scratchpad', p.scratch);
    expect(cl.code, cl.error + cl.out).toBe(0);
    const own = fs.readdirSync(p.scratch).filter((f) => /^queue-common-.+\.md$/.test(f) && f !== 'queue-common-codex.md');
    expect(own.length).toBe(1);
    expect(fs.readFileSync(path.join(p.scratch, own[0]), 'utf8')).not.toContain(CODEX);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-CL1-r1.md'), 'utf8')).not.toContain(CODEX);
    // The codex round's file is untouched by the default round.
    expect(fs.readFileSync(codexFile, 'utf8')).toBe(codexText);
  }, 120_000);

  // CODEX-WORDING-RED-1: B8-5 dropped <CLIENT_REPORT_WITH> from the fix-round Report paragraph only. Both forms keep it.
  it('the Report paragraph carries <CLIENT_REPORT_WITH> in the fix and the first-round form', () => {
    const template = fs.readFileSync(path.join(ROOT, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
    const report = (flag: string) => {
      const start = template.indexOf(`<!-- when: ${flag} -->\n**Report:**`);
      expect(start, `no ${flag} Report section`).toBeGreaterThan(-1);
      return template.slice(start, template.indexOf('<!-- /when -->', start));
    };
    expect(report('fix')).toContain('<CLIENT_REPORT_WITH>');
    expect(report('!fix')).toContain('<CLIENT_REPORT_WITH>');
  });
});

// HOST-WORK-1: the builder runner as real processes, from the launch plan to `ravenseat wait`. The client is a fake
// `claude` that is first on PATH, so the real program is never started and no model is called.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRunner.js`) as any;
const RVS = require(`${LIB}/reviewerStart.js`) as any;
const CLN = require(`${LIB}/clientLaunch.js`) as any;
const TL = require(`${LIB}/trackLauncher.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const AT = require(`${LIB}/logic/attempt.js`) as any;
const MD = require(`${LIB}/logic/missionDescriptor.js`) as any;
const PI = require(`${LIB}/pidIdentity.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RAVENSEAT = path.join(ROOT, 'scripts', 'orchestrator', 'ravenseat.mjs');

/** The fake client: notes how it was started, then hangs or does the work, as the mission file says. */
const FAKE = `
const fs = require('fs'), path = require('path'), cp = require('child_process');
const report = process.env.RAVENSEAT_REPORT_FILE;
const input = fs.readFileSync(0, 'utf8');
const mission = fs.readFileSync(process.env.RAVENSEAT_PROMPT_FILE, 'utf8');
fs.writeFileSync(path.join(path.dirname(report), 'started.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(2), input }));
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'system', subtype: 'init', session_id: 'fake-session', model: 'fake-model', agents: ['general-purpose', 'track', 'track-d', 'ravenseat:track', 'ravenseat:track-d'] });
if (mission.startsWith('FAKE HANGS')) setTimeout(() => {}, 300_000);
else {
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  fs.appendFileSync('new.txt', process.pid + '\\n');
  git('add', 'new.txt');
  git('commit', '-q', '-m', 'work');
  fs.writeFileSync(report, 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\\n');
  say({ type: 'result', subtype: 'success', is_error: false, session_id: 'fake-session', total_cost_usd: 0 });
}
`;

/** A queue with task T1 whose attempt a1 is launched through the plan of an orchestrator on another host. */
function launched(mission: string) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-builder-')));
  temporary.push(dir);
  const bin = path.join(dir, 'bin');
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, FAKE);
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${FAKE}`, { mode: 0o755 });

  const repo = path.join(dir, 'repo');
  const worktree = TL.worktreePathFor(repo, 'T1'); // where the queue itself makes it
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch);
  // The branch has a commit from before: only what this run adds counts as its work.
  copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'before' } });
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const fakeFirst = `${bin}${path.delimiter}${process.env[pathKey]}`;
  const configFile = path.join(dir, 'queue.config.json');
  // The first round goes through the plan of another host (below). The CLI can only run on a Claude Code host until HN-9,
  // so for the rounds `resume` starts, the setting names the same runner.
  const tracks = { launch: [process.execPath, CR.RUNNER] };
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] }, tracks }));
  const env = cleanGitEnv({
    [pathKey]: fakeFirst, GIT_CONFIG_GLOBAL: '/dev/null',
    QUEUE_FOLDER: dir, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(dir, 'transcripts'),
  });

  const promptFile = path.join(scratch, 'prompt-T1.md');
  fs.writeFileSync(promptFile, mission);
  const task = { id: 'T1', class: 'K', branch: 'queue/T1' };
  const report = path.join(scratch, 'T1', 'a1', 'track-result.md');
  const d = { ...MD.missionDescriptor(task, { client: 'claude', promptFile, baseSha: 'abc1234', attemptId: 'a1' }), report_file: report };
  const otherHost = { ...CL, currentHost: () => 'codex', host: (id: string) => CL.clientFor(id), runsAsAgent: () => false };
  const [entry] = CLN.plan([d], {}, { clients: otherHost }).launch;
  const payload = TL.buildLaunchPayload(entry.d, { root: repo, scratchpad: scratch, worktree, baseBranch: 'main' });
  const start = () => CL.launchThroughClient(payload, entry.cfg, { root: repo, launchDir: scratch, envFrom: env });
  const res = start();
  expect(res.ok, res.error ?? '').toBe(true);

  const now = new Date().toISOString();
  const attempts = AT.markLaunched([{ id: 'a1', state: 'reserved', round: 0, reserved: now, artifacts: { report, handover: null } }], {
    attemptId: 'a1', now, pid: res.pid, heartbeatFile: res.heartbeatFile, ...CLN.launchFacts(payload, res),
  });
  seedQueue(dir, {
    projects: {},
    tasks: [{ id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'running', started: now, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['new.txt', '.mcp.json'], added_by: 'owner', added_at: now }],
    after: (queue) => {
      queue.tasks[0].attempts = attempts;
    },
  });
  const wait = (hours = '0.01', ...a: string[]) => spawnSync(process.execPath, [RAVENSEAT, 'wait', '--timeout', hours, '--check-min', '5', '--scratchpad', scratch, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
  /** A queue command, as the orchestrator runs it from the main checkout. */
  const cli = (...a: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a: string[]) => execFileSync('git', ['-C', worktree, ...a], { env, encoding: 'utf8', windowsHide: true }).trim();
  const started = () => JSON.parse(fs.readFileSync(path.join(path.dirname(report), 'started.json'), 'utf8'));
  return { env, dir, repo, scratch, worktree, report, res, start, wait, cli, git, started, files: CR.runFiles(report, 'a1') };
}

const until = async (what: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !what() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  expect(what()).toBe(true);
};

/** Lets the test worker answer its parent between the blocking commands: after 60 s without that vitest reports an error. */
const breathe = () => new Promise((r) => setTimeout(r, 20));

describe('HOST-REV-1: the reviewers Ravenseat starts itself, as processes', () => {
  it('a reviewer leaves its report file; one that is replaced is stopped with its client and leaves none', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-reviewer-')));
    temporary.push(dir);
    // The fake client notes its start beside its prompt, then answers, or hangs as the security reviewer.
    const fake = `
const fs = require('fs'), path = require('path');
const input = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2), agent = args[args.indexOf('--agent') + 1];
const hangs = agent.endsWith('reviewer-security');
fs.writeFileSync(path.join(${JSON.stringify(dir)}, hangs ? 'hangs.json' : 'answers.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args, input, helper: process.env.RAVENSEAT_HELPER_RUN }));
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-session', agents: [agent], tools: ['Read', 'Grep', 'Glob'] }));
if (hangs) setTimeout(() => {}, 300_000);
else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'FINDINGS H=0 M=0 L=0' }));
`;
    const bin = path.join(dir, 'bin');
    const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, fake);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${fake}`, { mode: 0o755 });
    const agents = ['reviewer', 'reviewer-security'].map((role) => {
      const prompt = path.join(dir, `reviewer-${role}.md`);
      fs.writeFileSync(prompt, `the task of ${role}\n`);
      return { role, prompt };
    });
    const noted = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const state = () => noted('reviewer-reviewer-security.state.json');
    const clients = { ...CL, currentHost: () => 'codex', host: (id: string) => CL.clientFor(id), runsAsAgent: () => false };
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const before = process.env[pathKey];
    process.env[pathKey] = `${bin}${path.delimiter}${before}`;
    try {
      const lines = RVS.reviewerLines(agents, { id: 'T1', root: dir }, { clients });
      expect(lines.join('\n')).not.toContain('NOT STARTED');
      const report = path.join(dir, 'review-reviewer-claude.md');
      await until(() => fs.existsSync(report) && fs.existsSync(path.join(dir, 'hangs.json')));
      expect(fs.readFileSync(report, 'utf8')).toBe('FINDINGS H=0 M=0 L=0\n');
      const s = noted('answers.json');
      expect(fs.realpathSync.native(s.cwd)).toBe(dir);
      expect(s.input).toContain('the task of reviewer');
      expect(s.args[s.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');

      expect(s.helper).toBe('1');

      // The next receive replaces the prompt's run file: the old runner stops its own client and ends.
      const { pid } = noted('hangs.json');
      const runner = state().pid;
      expect(PI.pidAlive(pid)).toBe(true);
      fs.writeFileSync(path.join(dir, 'reviewer-reviewer-security.run.json'), JSON.stringify({ run: 'a newer one' }));
      await until(() => !PI.pidAlive(pid) && !PI.pidAlive(runner));
      expect(fs.existsSync(path.join(dir, 'review-reviewer-security-claude.md'))).toBe(false);
    } finally {
      if (before === undefined) delete process.env[pathKey];
      else process.env[pathKey] = before;
      // Whatever the test left ends itself: a runner without its run file stops its client.
      for (const a of agents) fs.rmSync(a.prompt.replace(/\.md$/, '.run.json'), { force: true });
    }
  }, 120_000);
});

describe('HOST-WORK-1: the builder runner, as processes', () => {
  it('a fake builder run writes events, report and finish file, and ravenseat wait reports it as done, once', async () => {
    const t = launched('do the work');
    await breathe();
    const r = t.wait();
    await breathe();
    expect(r.stdout, r.stderr).toMatch(/^BUILDER DONE T1: .*1 new commit.* Next: .+ receive T1 --scratchpad /m);
    expect(r.status).toBe(0);
    for (const f of [t.files.events, t.files.finish, t.report]) expect(fs.existsSync(f)).toBe(true);
    // Started in the task's own worktree, as the track agent, with the prompt on stdin.
    const s = t.started();
    expect(fs.realpathSync.native(s.cwd)).toBe(fs.realpathSync.native(t.worktree));
    expect(s.args).toContain('--agent');
    expect(s.input).toContain('prompt-T1.md');
    // The same attempt is never run twice, and the same end wakes nobody twice.
    expect(t.start()).toMatchObject({ ok: false, error: expect.stringContaining('was started before') });
    expect(t.wait('0.001').stdout).not.toContain('BUILDER');
    await breathe();

    // The settings the client would load from the worktree, through the real launcher, git and queue. An allowed start gets
    // as far as "was started before".
    const start = () => t.start().error;
    const put = (root: string, file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    };
    put(t.worktree, '.claude/settings.json', '{"mine":1}\n');
    expect(start()).toContain('.claude/settings.json is not the same');
    // As on the base branch, also when the main checkout does not have it.
    const main = (...a: string[]) => execFileSync('git', ['-C', t.repo, ...ID, ...a], { env: t.env, windowsHide: true, stdio: 'pipe' });
    put(t.repo, '.claude/settings.json', '{"mine":1}\n');
    main('add', '.claude/settings.json');
    main('commit', '-q', '-m', 'settings');
    fs.rmSync(path.join(t.repo, '.claude', 'settings.json'));
    expect(start()).toContain('was started before');
    await breathe();
    // A file the task owns: refused while the launcher finds no queue, allowed once the main checkout says where it is.
    put(t.worktree, '.mcp.json', '{}\n');
    expect(start()).toContain('.mcp.json is not the same');
    put(t.repo, 'queue.config.json', JSON.stringify({ baseBranch: 'main', dataFolder: '..' }));
    expect(start()).toContain('was started before');
    // One it does not own is still refused.
    put(t.worktree, '.claude/settings.json', '{"mine":2}\n');
    expect(start()).toContain('.claude/settings.json is not the same');
    // A project Ravenseat is copied into.
    put(t.repo, 'scripts/orchestrator/ravenseat.mjs', '');
    expect(start()).toContain('Ravenseat is copied into this project');
    await breathe();
  }, 120_000);

  it('a second round through resume runs in the worktree resume detached, on the branch again', async () => {
    const t = launched('do the work');
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: /m);
    await breathe();
    const received = t.cli('receive', 'T1', '--scratchpad', t.scratch);
    expect(received.code, received.out).toBe(0);
    await breathe();
    const findings = path.join(t.dir, 'findings.md');
    fs.writeFileSync(findings, '- H1: say it better in new.txt\n');
    const first = t.git('rev-parse', 'queue/T1');
    // A hook in a folder the builder can write notes the branch it runs on: nothing when resume detaches, and the runner's
    // own switch back must not run it.
    const noted = path.join(t.dir, 'hook-ran');
    fs.mkdirSync(path.join(t.worktree, '.husky'));
    fs.writeFileSync(path.join(t.worktree, '.husky', 'post-checkout'), `#!/bin/sh\ngit symbolic-ref -q HEAD >> '${noted.replace(/\\/g, '/')}'\nexit 0\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(t.repo, '.git', 'info', 'exclude'), '\n.husky/\n');
    t.git('config', 'core.hooksPath', '.husky');
    const resumed = t.cli('resume', 'T1', '--reason', 'fix', '--new-agent', '--findings-file', findings, '--scratchpad', t.scratch);
    expect(resumed.out).toContain('freed for the new agent (git switch --detach)');
    expect(resumed.out).not.toContain('LAUNCH FAILED');
    expect(resumed.code, resumed.out).toBe(0);
    expect(fs.readFileSync(noted, 'utf8')).toBe('');
    await breathe();
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .*1 new commit/m);
    expect(t.git('symbolic-ref', '--short', 'HEAD')).toBe('queue/T1');
    expect(t.git('rev-parse', 'queue/T1^')).toBe(first);
    await breathe();
  }, 240_000);

  it('stopping a run stops only the process the runner started, wait says it is not done, and its next commands start a new run', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: cleanGitEnv() });
    try {
      const t = launched('FAKE HANGS');
      await until(() => fs.existsSync(path.join(path.dirname(t.report), 'started.json')));
      const { pid } = t.started();
      expect(PI.pidAlive(pid)).toBe(true);
      const stop = spawnSync(process.execPath, [path.resolve(RAVENSEAT, '..', 'client-runner.mjs'), '--stop', t.files.start], { env: t.env, encoding: 'utf8', windowsHide: true });
      expect(stop.status, stop.stderr).toBe(0);
      await until(() => fs.existsSync(t.files.finish));
      expect(JSON.parse(fs.readFileSync(t.files.finish, 'utf8'))).toMatchObject({ done: false, outcome: 'stopped' });
      await until(() => !PI.pidAlive(pid) && !PI.pidAlive(t.res.pid));
      expect(PI.pidAlive(other.pid)).toBe(true);
      const said = t.wait('0.01', '--pulse').stdout;
      const next = /^BUILDER NOT DONE T1: it was stopped\. Next: .*?(attempt close T1 .+), then .*?(resume T1 --reason context .+)$/m.exec(said);
      expect(next, said).not.toBeNull();
      for (const command of next!.slice(1)) {
        const r = t.cli(...command.trim().split(' '));
        expect(r.code, r.out).toBe(0);
        await breathe();
      }
      // The new prompt does not ask the fake to hang, so this round does the work.
      expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .*1 new commit/m);
    } finally {
      other.kill();
    }
  }, 240_000);
});
