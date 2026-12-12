// =============================================================
// queueClient.test.ts: a task for another client (here codex) is never started as an agent of the orchestrator
// (CX-0a, owner 06.12), and `pick` prints the command that runs it by hand (CX-0b).
//
// Locks: (1) add takes `client` and the alias `runner` (stored as client) and refuses an unknown one with the known list;
// edit changes it, info shows it; (2) next leaves a codex task out and prints WAITING FOR CLIENT with the pick command;
// client.waitingLine false hides that line; (3) start refuses it, also with --force, and leaves it waiting; (4) fill
// starts the default task and never writes an agent line, prompt or fill entry for the codex task; fill --ids refuses
// it; (5) pick prints the codex command with the read-only sandbox and make-queue-common --client codex.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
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
  return { run, tasks, taskOf, scratch, inReview };
}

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
    const quiet = twoTasks({ client: { waitingLine: false } }).run('next');
    expect(quiet.out).not.toContain('WAITING FOR CLIENT');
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

  it('pick prints the codex command with the read-only sandbox and the codex mission addendum', () => {
    const p = twoTasks();
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.taskOf('CX1').status).toBe('picked');
    expect(r.out).toContain('make-queue-common.mjs --client codex --out');
    expect(r.out).toMatch(/3b\. Run it: Codex, run by hand \(read-only sandbox; not an agent of this session\) \(bash or PowerShell, not cmd\): codex exec --sandbox read-only --cd \.claude\/worktrees\/queue-CX1 --output-last-message /);
    expect(r.out).toContain(path.join(p.scratch, 'CX1', 'track-result.md'));
    // A default task's pick is as before: no client flag, no run line.
    const d = p.run('pick', 'CL1', '--by', 'owner');
    expect(d.out).not.toContain('--client');
    expect(d.out).not.toContain('3b.');
  });
});

// cx0 follow-up (SPOR 06.12 g): a fix round (resume) writes the common protocol in the task's client wording (fix round
// 1, L2), run for real here instead of reading run.mjs; and the protocol file is named per client, so a Codex round and
// a Claude round (or fill) in the same scratchpad never share one file.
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
});
