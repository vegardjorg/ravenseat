// =============================================================
// queueClient.test.ts: a task for another client (here codex) is never started as an agent of the orchestrator
// (CX-0a, owner 06.12), and `pick` prints the command that runs it by hand (CX-0b).
//
// Locks: (1) add takes `client` and the alias `runner` (stored as client) and refuses an unknown one with the known list;
// edit changes it, info shows it; (2) next leaves a codex task out and prints WAITING FOR CLIENT with the pick command;
// client.waitingLine false hides that line; (3) start refuses it, also with --force, and leaves it waiting; (4) fill
// starts the default task and never writes an agent line, prompt or fill entry for the codex task; fill --ids refuses
// it; (5) pick prints the codex command with full access and make-queue-common --client codex; (6) CLW-1: pick
// reserves a fresh attempt (base, own report folder) and names it in the line; receive refuses another attempt's report.
// The builder and reviewer runs as real processes are in clientRunner.e2e.test.ts.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { noSavedPath } from './helpers/noSavedPath';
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

  it('SELF-CODEX-1: add and edit take writing work for codex without a read-only warning', () => {
    const p = setup();
    const a = p.run('add', '--approved', '--json', JSON.stringify(task('W1', { client: 'codex' })));
    expect(a.code, a.error).toBe(0);
    expect(p.taskOf('W1')).toMatchObject({ client: 'codex', class: 'K' });
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('W3'))).code).toBe(0);
    const e = p.run('edit', 'W3', '--json', JSON.stringify({ client: 'codex' }));
    expect(e.code, e.error).toBe(0);
    for (const out of [a.out, p.run('add', '--warnings', 'W1').out, e.out]) expect(out).not.toMatch(/only runs read-only/);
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
    const mission = fs.readFileSync(prompt, 'utf8');
    expect(mission).toContain('codex saves that message as the report');
    expect(mission).not.toMatch(/read-only sandbox/);
    // CLW-1: the line names the attempt pick reserved and its base, and the report is the attempt's own.
    const step = r.out.split('\n').find((l) => l.includes('codex exec')) ?? '';
    expect(step).toMatch(/Codex, one command \(attempt a1 from base [0-9a-f]{40}; full access; a run of its own, not an agent of this session\) \(bash or PowerShell, not cmd\): codex exec --sandbox danger-full-access -c approval_policy=never --cd /);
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
  it('pick for antigravity without a scratchpad: the mission in the data folder, the work folder in temp, and receive keeps a copy of the report', () => {
    const p = setup();
    // The branch is already there at the base with no worktree (a hand run that was cleaned up): pick reuses it.
    p.g(['branch', 'queue/AG1']);
    expect(p.run('add', '--approved', '--json', JSON.stringify(task('AG1', { client: 'antigravity' }))).code).toBe(0);
    const tmp = path.join(p.folder, 'tmp');
    fs.mkdirSync(tmp);
    const temp = { TEMP: tmp, TMP: tmp, TMPDIR: tmp };
    const r = p.runEnv(temp, 'pick', 'AG1', '--by', 'owner');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).not.toMatch(CLI_STEPS);
    expect(p.g(['-C', worktreeOf(p, 'AG1'), 'branch', '--show-current'])).toBe('queue/AG1');
    const [project] = fs.readdirSync(path.join(tmp, 'queue-track'));
    expect(project).toMatch(/^repo-[0-9a-f]{8}$/);
    const scratch = path.join(tmp, 'queue-track', project);
    const report = path.join(scratch, 'AG1', 'a1', 'track-result.md');
    const step = r.out.split('\n').find((l) => l.includes('agy --dangerously-skip-permissions')) ?? '';
    // SCRATCH-OUT-TEMP: the prompt in the data folder, the report in the attempt's own folder under the temp work root.
    const kept = path.join(p.folder, 'mission', 'tracks');
    const prompt = path.join(kept, 'prompt-AG1.md');
    for (const x of [JSON.stringify(worktreeOf(p, 'AG1')), prompt, report]) expect(step).toContain(x);
    expect(fs.existsSync(prompt)).toBe(true);
    expect(fs.existsSync(path.join(scratch, 'prompt-AG1.md'))).toBe(false);
    expect(p.taskOf('AG1').scratchpad).toBe(kept);
    // REVIEW-SMALL-PACK-1 (M3): only the user can open the default folder (Windows has no such mode).
    if (process.platform !== 'win32') expect(fs.statSync(scratch).mode & 0o777).toBe(0o700);
    expect(r.out).not.toContain('reuses the worktree');
    fs.writeFileSync(report, 'RESULT status=PARTIAL branch=queue/AG1 commits=0 migr=- gates=RED probe=- ownerQuestions=0 edge=- attempt=a1\n');
    fs.writeFileSync(path.join(path.dirname(report), 'handover.md'), 'what is left\n');
    const got = p.runEnv(temp, 'receive', 'AG1');
    expect(got.error + got.out).toContain('The track says: RESULT status=PARTIAL');
    // Written by hand, with no draft-result: receive keeps the copy, and it stands in when the temp folder is cleared.
    expect(fs.existsSync(path.join(kept, 'AG1', 'a1', 'track-result.md')), got.error + got.out).toBe(true);
    expect(fs.readFileSync(path.join(kept, 'AG1', 'a1', 'track-result.md'), 'utf8')).toBe(fs.readFileSync(report, 'utf8'));
    expect(fs.readFileSync(path.join(kept, 'AG1', 'a1', 'handover.md'), 'utf8')).toBe('what is left\n');
    fs.rmSync(path.join(tmp, 'queue-track'), { recursive: true, force: true });
    const again = p.runEnv(temp, 'receive', 'AG1');
    expect(again.error + again.out).toContain('The track says: RESULT status=PARTIAL');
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

  // e2e-ok: only the real git knows whether its own stale record stops git worktree add
  it('a worktree folder deleted by hand: pick makes it again and clears only that stale record', () => {
    const p = twoTasks();
    for (const id of ['CX1', 'OTHER']) {
      p.g(['worktree', 'add', '-q', '-b', `queue/${id}`, worktreeOf(p, id)]);
      fs.rmSync(worktreeOf(p, id), { recursive: true, force: true });
    }
    const r = p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.taskOf('CX1').status).toBe('picked');
    expect(p.g(['-C', worktreeOf(p, 'CX1'), 'branch', '--show-current'])).toBe('queue/CX1');
    expect(p.g(['worktree', 'list', '--porcelain'])).toContain('branch refs/heads/queue/OTHER');
  }, 120_000);

  // e2e-ok: the refusals must leave the queue file and git's own records as they were
  it('a worktree folder deleted by hand: a locked record, or a branch with work, stops the pick and nothing is cleared', () => {
    const p = twoTasks();
    const wt = worktreeOf(p, 'CX1');
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', wt]);
    p.g(['worktree', 'lock', wt]);
    fs.rmSync(wt, { recursive: true, force: true });
    const pick = () => p.run('pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
    const untouched = () => {
      expect(p.taskOf('CX1').status).toBe('waiting');
      expect(p.g(['worktree', 'list', '--porcelain'])).toContain('branch refs/heads/queue/CX1');
    };
    const locked = pick();
    expect(locked.code).not.toBe(0);
    expect((locked.error + locked.out).trim()).toMatch(/^CX1 is not picked: .*queue-CX1 is gone, but git has its record locked; .*git worktree unlock "[^"]*queue-CX1".*$/);
    untouched();
    p.g(['worktree', 'unlock', wt]);
    const work = p.g(['commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'work']);
    p.g(['update-ref', 'refs/heads/queue/CX1', work]);
    const ahead = pick();
    expect(ahead.code).not.toBe(0);
    expect((ahead.error + ahead.out).trim()).toMatch(/^CX1 is not picked: branch queue\/CX1 is at [0-9a-f]{8}, not at the base .*$/);
    untouched();
    expect(p.g(['rev-parse', 'queue/CX1'])).toBe(work);
  }, 120_000);

  /** Runs pick with a preload that changes what lstat says about `at`: `body` is the code that runs instead of it. */
  const pickWithLstat = (p: ReturnType<typeof setup>, at: string, body: string) => {
    const preload = path.join(p.folder, 'preload.cjs');
    fs.writeFileSync(
      preload,
      `const fs = require('fs');
const path = require('path');
const real = fs.lstatSync;
// The folder's parent by its real path, so a short name (RUNNER~1 in the Windows CI temp folder) and the long one match.
const key = (p) => {
  const r = path.resolve(p);
  let dir = path.dirname(r);
  try { dir = fs.realpathSync.native(dir); } catch {}
  const k = path.join(dir, path.basename(r));
  return process.platform === 'win32' ? k.toLowerCase() : k;
};
const at = key(${JSON.stringify(path.resolve(at))});
fs.lstatSync = function (f, ...rest) {
  if (typeof f === 'string' && key(f) === at) { ${body} }
  return real.call(this, f, ...rest);
};
require('module').syncBuiltinESMExports();
`,
    );
    const NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim();
    return p.runEnv({ NODE_OPTIONS }, 'pick', 'CX1', '--by', 'owner', '--scratchpad', p.scratch);
  };

  // e2e-ok: the refusal must come before the queue file and git's own records are touched
  it('a worktree folder that cannot be looked at (EACCES) stops the pick, and its record is not cleared', () => {
    const p = twoTasks();
    const wt = worktreeOf(p, 'CX1');
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', wt]);
    fs.rmSync(wt, { recursive: true, force: true });
    const r = pickWithLstat(p, wt, "throw Object.assign(new Error('EACCES: no'), { code: 'EACCES' });");
    expect(r.code).not.toBe(0);
    expect((r.error + r.out).trim()).toMatch(/^CX1 is not picked: the worktree .*queue-CX1 of queue\/CX1 cannot be read \(EACCES\)$/);
    expect(p.taskOf('CX1').status).toBe('waiting');
    expect(p.g(['worktree', 'list', '--porcelain'])).toContain('branch refs/heads/queue/CX1');
  });

  // e2e-ok: git itself must refuse to remove a folder that came back with edits after the check
  it('a worktree folder that is back with edits after the check: git worktree remove fails, and the edits stay', () => {
    const p = twoTasks();
    const old = path.join(p.folder, 'elsewhere');
    const away = `${old}-away`;
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', old]);
    fs.writeFileSync(path.join(old, 'left-over.txt'), 'old edits\n');
    fs.renameSync(old, away);
    // The folder is gone when pick looks, and moved back right after.
    const r = pickWithLstat(p, old, `if (fs.existsSync(${JSON.stringify(away)})) { fs.renameSync(${JSON.stringify(away)}, f); throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }`);
    expect(r.code).not.toBe(0);
    expect(r.error).toMatch(/CX1 is picked, but git worktree remove failed:/);
    expect(r.error).toContain('ravenseat release CX1, then pick it again.');
    expect(fs.readFileSync(path.join(old, 'left-over.txt'), 'utf8')).toBe('old edits\n');
    expect(fs.existsSync(worktreeOf(p, 'CX1'))).toBe(false);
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
    // What an npm install puts beside codex.cmd. Without it doctor looks further on PATH and asks a Codex installed here.
    const script = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, "if (process.argv[2] === '--version') console.log('codex-cli 0.0.0-standin');\n");
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const r = doctor({ [key]: `${bin}${path.delimiter}${process.env[key]}` });
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain(`node "${path.join(ROOT, 'scripts', 'orchestrator', 'ravenseat.mjs')}" <command>`);
    expect(r.out).toMatch(/^OK +clients +codex is on PATH/m);
    // Windows only asks: the kept answer names the stand-in, and no other Codex.
    if (process.platform === 'win32') {
      const kept = JSON.parse(fs.readFileSync(path.join(p.folder, 'codex', 'sandbox.json'), 'utf8'));
      expect(Object.entries(kept.answers)).toEqual([[expect.stringMatching(/^codex-cli 0\.0\.0-standin @ /), 'works']]);
    }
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
    const r = p.run('add', '--approved', '--json', JSON.stringify({ tasks: [task('CX1', { client: 'codex', class: 'U', content_min: 60, value: 10 }), task('CL1')] }));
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
    const CODEX = 'codex saves that message as the report';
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

  // OWNER-ASK-FIX-1 (427): the launch started in the folder git still listed, which no longer was there.
  // e2e-ok: only the real git keeps a record of a deleted worktree and refuses to remove a locked one
  it('a worktree folder deleted by hand is made again before the launch; a locked record fails the launch', () => {
    const launch = [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-6'}))"];
    const p = setup({ clients: { codex: { autoLaunch: true, launch } } });
    expect(p.run('add', '--approved', '--json', JSON.stringify({ tasks: [task('CX1', { client: 'codex', class: 'U', content_min: 60, value: 10 })] })).code).toBe(0);
    const wt = path.join(p.scratch, 'old-worktree');
    p.g(['worktree', 'add', '-q', '-b', 'queue/CX1', wt]);
    p.g(['worktree', 'lock', wt]);
    fs.rmSync(wt, { recursive: true });
    const held = p.run('start', 'CX1', '--scratchpad', p.scratch);
    expect(held.error + held.out).toContain('git keeps its record');
    expect(p.taskOf('CX1').status).toBe('waiting');
    p.g(['worktree', 'unlock', wt]);
    const r = p.run('start', 'CX1', '--scratchpad', p.scratch);
    expect(r.out, r.error + r.out).toMatch(/^LAUNCHED CX1 \(/m);
    const now = /^worktree (.+)\r?\n(?:.+\r?\n)*?branch refs\/heads\/queue\/CX1$/m.exec(String(p.g(['worktree', 'list', '--porcelain'])))?.[1] ?? '';
    expect(fs.existsSync(now), now).toBe(true);
  }, 120_000);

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
  const CODEX = 'codex saves that message as the report';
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

// clientRoutes.build and .investigate through the real fill, start and resume, with a launcher or a codex program that is a
// stand-in. The rules themselves are tested without a process in lib/__tests__/clientRoutes.test.ts and routeCommand.test.ts.
describe('a client chosen for Build and Investigate (ROUTE-BUILD-CLIENT-1)', () => {
  type Attempt = { client: string; routed?: { model: string | null; effort?: string } };
  type Task = { id: string; status: string; client?: string; attempts: Attempt[] };
  const LAUNCHER = [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"];
  /** Codex with a launcher of the user's own, so nothing asks if codex is installed on this machine. */
  const WITH_LAUNCHER = { tracks: { launchPrepareWorktree: false }, clients: { codex: { launch: LAUNCHER } } };

  function routedQueue(config: Record<string, unknown>, tasks: Record<string, unknown>[]) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'route-flow-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo, { branch: 'develop' });
    seedQueue(folder, { projects: {}, extra: { next_migr: 3600 }, now: '2026-01-01T00:00:00.000Z' });
    const configFile = path.join(folder, 'queue.config.json');
    const configure = (more: Record<string, unknown>) => fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config, ...more }));
    configure({});
    const scratch = path.join(folder, 'scratch');
    // Without any codex of this machine: its folders leave PATH, it is not found outside it, and its keys and home are not passed on.
    const env = cleanGitEnv({ ...noSavedPath(folder),QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'), CODEX_HOME: path.join(folder, 'codex-home'), OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined });
    const pathName = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const has = (dir: string) => ['codex', 'codex.exe', 'codex.cmd'].some((f) => fs.existsSync(path.join(dir, f)));
    env[pathName] = (env[pathName] ?? '').split(path.delimiter).filter((d) => d && !has(d)).join(path.delimiter);
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
      return { code: r.status, out: r.stdout ?? '', all: (r.stderr ?? '') + (r.stdout ?? '') };
    };
    const taskOf = (id: string) => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Task[]).find((t) => t.id === id) as Task;
    const launchOf = (name: string) => fs.readFileSync(path.join(scratch, `launch-${name}.json`), 'utf8');
    /** A codex first on PATH that only answers the question whether it is signed in. */
    const signedOutCodex = () => {
      const bin = path.join(folder, 'bin');
      const js = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      fs.mkdirSync(path.dirname(js), { recursive: true });
      fs.writeFileSync(js, "console.error('Not logged in');\nprocess.exit(1);\n");
      fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 1\r\n');
      fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "Not logged in" >&2\nexit 1\n', { mode: 0o755 });
      env[pathName] = `${bin}${path.delimiter}${env[pathName]}`;
    };
    const added = run('add', '--approved', '--json', JSON.stringify({ tasks: tasks.map((t) => task(String(t.id), t)) }));
    expect(added.code, added.all).toBe(0);
    return { run, configure, taskOf, launchOf, scratch, repo, folder, signedOutCodex };
  }
  const agentLineOf = (out: string, id: string) => out.split('\n').some((l) => l.includes(`You are track ${id} `));

  // e2e-ok: the launch file and the agent lines only exist after a real fill
  it('acceptance 1 and 5: fill starts a task without a client with Codex and sends no Claude model; one that names a client keeps it', () => {
    const p = routedQueue({ ...WITH_LAUNCHER, clientRoutes: { build: 'codex' }, models: { byClass: { K: 'opus' } } }, [{ id: 'FREE' }, { id: 'MINE', client: 'claude' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED FREE \(/m);
    expect(agentLineOf(r.out, 'FREE')).toBe(false);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'codex', routed: { model: null } }] });
    expect(p.taskOf('FREE')).not.toHaveProperty('client');
    expect(JSON.parse(p.launchOf('FREE'))).toMatchObject({ client: 'codex' });
    expect(p.launchOf('FREE')).not.toMatch(/opus|sonnet|haiku/i);

    expect(agentLineOf(r.out, 'MINE')).toBe(true);
    expect(r.out).not.toMatch(/LAUNCHED MINE/);
    expect(p.taskOf('MINE')).toMatchObject({ client: 'claude', attempts: [{ client: 'claude' }] });
    expect(p.taskOf('MINE').attempts[0]).not.toHaveProperty('routed');
  }, 120_000);

  // e2e-ok: start and resume are two commands that share the attempt in queue.json
  it('start follows the choice with its model and effort, and a later round stays with that client when the choice is taken away', () => {
    const p = routedQueue({ ...WITH_LAUNCHER, clientRoutes: { investigate: { client: 'codex', model: 'gpt-5', effort: 'low' }, build: { client: 'claude', effort: 'low' } } }, [{ id: 'ASK', class: 'U' }, { id: 'HERE', class: 'D' }]);
    const r = p.run('start', 'ASK', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED ASK \(/m);
    expect(JSON.parse(p.launchOf('ASK'))).toMatchObject({ client: 'codex', model: 'gpt-5', effort: 'low', explicit_effort: 'low' });

    // The client that leads, with only an effort: a plain start prints its agent line.
    const here = p.run('start', 'HERE');
    expect(here.code, here.all).toBe(0);
    expect(p.taskOf('HERE').attempts[0]).toMatchObject({ client: 'claude', routed: { model: null, effort: 'low' } });
    expect(here.out).toMatch(/effort=low/);

    p.configure({ clientRoutes: {} });
    expect(p.run('attempt', 'close', 'ASK', '--outcome', 'interrupted').code).toBe(0);
    const branch = spawnSync('git', ['-C', p.repo, 'branch', 'queue/ASK'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
    expect(branch.status, branch.stderr).toBe(0);
    const again = p.run('resume', 'ASK', '--reason', 'context', '--scratchpad', p.scratch);
    expect(again.code, again.all).toBe(0);
    expect(again.out).toMatch(/^LAUNCHED ASK-r1 \(/m);
    expect(JSON.parse(p.launchOf('ASK-r1'))).toMatchObject({ client: 'codex', model: 'gpt-5', effort: 'low' });
    expect(p.taskOf('ASK').attempts.at(-1)).toMatchObject({ client: 'codex', routed: { model: 'gpt-5', effort: 'low' } });
  }, 120_000);

  // e2e-ok: what a type gives is stored by fill and read by resume, two commands that share the attempt in queue.json
  it('TYPE-BUILD-1: fill starts a task with the client, model, effort and text of its type, and a later round keeps them when the type changes', () => {
    const payments = { base: 'K', mission: 'Never log card data.', build: { client: 'codex', model: 'gpt-5', effort: 'low' } };
    const p = routedQueue({ ...WITH_LAUNCHER, taskTypes: { payments } }, [{ id: 'PAY', type: 'payments' }, { id: 'MINE', type: 'payments', client: 'claude', model: 'opus' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^PAY: from your type payments: client Codex, model gpt-5, effort low, text in the mission\.$/m);
    expect(r.out).toMatch(/^MINE: from your type payments: effort low, text in the mission\.$/m);
    expect(JSON.parse(p.launchOf('PAY'))).toMatchObject({ client: 'codex', model: 'gpt-5', effort: 'low' });
    expect(p.taskOf('PAY').attempts).toMatchObject([{ client: 'codex', typed: { type: 'payments', ...payments.build } }]);
    expect(r.out).toMatch(/model=opus · effort=low · message: You are track MINE /);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-PAY.md'), 'utf8')).toContain('**For every task of the type payments:**\nNever log card data.');

    // Both ways a type can change: the config file, and `types off` in queue.json.
    p.configure({ taskTypes: { payments: { ...payments, build: { client: 'claude', model: 'haiku' } } } });
    expect(p.run('types', 'off', 'payments').code).toBe(0);
    expect(p.run('attempt', 'close', 'PAY', '--outcome', 'interrupted').code).toBe(0);
    const branch = spawnSync('git', ['-C', p.repo, 'branch', 'queue/PAY'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
    expect(branch.status, branch.stderr).toBe(0);
    const again = p.run('resume', 'PAY', '--reason', 'context', '--scratchpad', p.scratch);
    expect(again.code, again.all).toBe(0);
    expect(JSON.parse(p.launchOf('PAY-r1'))).toMatchObject({ client: 'codex', model: 'gpt-5', effort: 'low' });
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-PAY-r1.md'), 'utf8')).toContain('Never log card data.');
    expect(p.taskOf('PAY').attempts.at(-1)).toMatchObject({ client: 'codex', typed: { type: 'payments', ...payments.build } });
  }, 120_000);

  it('TYPE-BUILD-1: a change of a type in queue.json counts for a caller that has only the task, at once', () => {
    const lib = (name: string) => require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', name)); // eslint-disable-line @typescript-eslint/no-require-imports
    const QC = lib('queueConfig.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'type-override-'));
    temporary.push(root);
    const cfg = { ...QC.merge(QC.STANDARD, { taskTypes: { payments: { base: 'K', mission: 'Never log card data.', build: { client: 'codex', model: 'gpt-5' } } } }), root, dataFolder: '' };
    const pay = { id: 'PAY', class: 'K', type: 'payments', status: 'waiting' };
    const model = () => lib('routeTable.js').modelFor(pay, { cfg, hostId: 'claude' }).model;
    const text = (task: object) => lib('taskTypes.js').missionOf(task, { cfg });
    const was = process.env.QUEUE_FOLDER;
    try {
      delete process.env.QUEUE_FOLDER;
      expect(model()).toBe('gpt-5'); // no file yet
      seedQueue(root, { extra: { taskTypes: { payments: { model: 'gpt-55' } } } });
      expect(model()).toBe('gpt-55');
      seedQueue(root, { extra: { taskTypes: { payments: { off: true } } } });
      expect(lib('taskFields.js').clientChoice(pay, { cfg, hostId: 'claude' })).toEqual({ client: null, by: null, model: null, problem: null, away: null });
      expect(lib('taskTypes.js').namesClient(cfg)).toBe(false);
      expect(text(pay)).toBeFalsy();
      expect(text({ ...pay, attempts: [{ id: 'a1', typed: { type: 'payments' } }] })).toBe('Never log card data.');
      fs.writeFileSync(path.join(root, 'queue.json'), '{ broken');
      expect(model()).toBe('gpt-5');
    } finally {
      if (was !== undefined) process.env.QUEUE_FOLDER = was;
    }
  });

  // e2e-ok: fill looks for the program on the real PATH before it takes the queue lock
  it('acceptance 4: Codex is not here: fill leaves the task to the client that leads, with one line saying why', () => {
    const p = routedQueue({ clientRoutes: { build: 'codex' } }, [{ id: 'FREE' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out.match(/^FREE: Codex cannot do this now: .+\. Claude does it\.$/gm)).toHaveLength(1);
    expect(agentLineOf(r.out, 'FREE')).toBe(true);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'claude' }] });
    expect(p.taskOf('FREE').attempts[0]).not.toHaveProperty('routed');
  }, 120_000);

  // e2e-ok: start runs the client's own sign-in question as a process
  it('acceptance 4: Codex is signed out: start does the same and says that', () => {
    const p = routedQueue({ clientRoutes: { build: 'codex' } }, [{ id: 'FREE' }]);
    p.signedOutCodex();
    const r = p.run('start', 'FREE', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^FREE: Codex cannot do this now: it is not signed in\. Claude does it\.$/m);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'claude' }] });
  }, 120_000);

  /** Claude's own reading: 93 % of the 5-hour window is used, and it resets in two hours. */
  const claudeIsLow = (folder: string, week: object | null = null) =>
    fs.writeFileSync(path.join(folder, 'rate-limits.json'), JSON.stringify({ time: new Date().toISOString(), client: 'claude', five_hour: { used_percentage: 93, resets_at: Math.round(Date.now() / 1000) + 7200 }, seven_day: week }));

  // e2e-ok: the launch file and the stored attempt only exist after a real fill
  it('SPARE-CLIENT-1: Claude is low: fill starts new tasks through the spare\'s launcher, also past the cap of Claude\'s own forecast', () => {
    const p = routedQueue({ ...WITH_LAUNCHER, clientRoutes: { spare: 'codex' } }, [{ id: 'MINE', client: 'claude' }, { id: 'MINE2', client: 'claude' }, { id: 'FREE' }, { id: 'FREE2' }]);
    claudeIsLow(p.folder, { used_percentage: 97, resets_at: Math.round(Date.now() / 1000) + 3 * 86_400 });
    // The cap is on, and one delivered track this week gives the forecast its pace: one more of Claude's own may start.
    const file = path.join(p.folder, 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    queue.capacity = { mode: 'cap' };
    queue.tasks.push({ ...queue.tasks[0], id: 'BEFORE', status: 'done', started: ago(12), delivered: ago(2), done: ago(1), owned_files: ['before.ts'] });
    fs.writeFileSync(file, JSON.stringify(queue));
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toContain('Quota cap: starts at most 1 new ones');
    expect(r.out.match(/^Claude has used 97 % of its week \(resets .+\): 2 new tasks go to Codex, your spare\. .*$/gm)).toHaveLength(1);
    expect([p.taskOf('MINE').status, p.taskOf('MINE2').status].sort()).toEqual(['running', 'waiting']);
    for (const id of ['FREE', 'FREE2']) {
      expect(r.out).toMatch(new RegExp(`^LAUNCHED ${id} \\(`, 'm'));
      expect(p.taskOf(id)).toMatchObject({ status: 'running', attempts: [{ client: 'codex', routed: { model: null } }] });
      expect(p.taskOf(id)).not.toHaveProperty('client');
      expect(JSON.parse(p.launchOf(id))).toMatchObject({ client: 'codex' });
    }
    const mine = ['MINE', 'MINE2'].find((id) => p.taskOf(id).status === 'running') as string;
    expect(agentLineOf(r.out, mine)).toBe(true);
    expect(p.taskOf(mine)).toMatchObject({ client: 'claude', attempts: [{ client: 'claude' }] });
  }, 120_000);

  // e2e-ok: start has its own way to the look before the lock
  it('SPARE-CLIENT-1: start follows the spare too, and without one a low Claude changes nothing', () => {
    const p = routedQueue(WITH_LAUNCHER, [{ id: 'STAYS' }, { id: 'GOES' }]);
    claudeIsLow(p.folder);
    const before = p.run('start', 'STAYS', '--scratchpad', p.scratch);
    expect(before.code, before.all).toBe(0);
    expect(before.out).not.toContain('spare');
    expect(p.taskOf('STAYS').attempts[0]).toMatchObject({ client: 'claude' });
    p.configure({ clientRoutes: { spare: 'codex' } });
    const r = p.run('start', 'GOES', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^Claude has used 93 % .*: 1 new task goes to Codex, your spare\./m);
    expect(r.out).toMatch(/^LAUNCHED GOES \(/m);
    expect(p.taskOf('GOES').attempts[0]).toMatchObject({ client: 'codex', routed: { model: null } });
  }, 120_000);

  // e2e-ok: the line about the wrong name is printed by the real fill
  it('a name in the file that is no client: the leader builds, and the line names the mistake', () => {
    const p = routedQueue({ clientRoutes: { build: 'codexx' } }, [{ id: 'FREE' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^FREE: the choice on the Routing tab is wrong, so Claude does it: clientRoutes\.build names the unknown client "codexx"/m);
    expect(agentLineOf(r.out, 'FREE')).toBe(true);
  }, 120_000);
});
