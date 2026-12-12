// =============================================================
// receiveChecks.test.ts: `ravenseat receive` takes a delivery whose track detached its worktree (FR-29).
//
// Locks: (1) a delivered branch that no worktree holds (the track detached, and its worktree was then removed) is
// received without hand steps: receive adds a worktree for the branch in the queue's worktree folder
// (.claude/worktrees/queue-<id>), runs prepare-track --continue there, says so in one line, and the quick gates and the
// done command run in it on the delivered tip; (2) a taken folder gets a free -<n> suffix; (3) a branch that does not
// exist still stops with the same message, and no worktree is added.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT), as
// queueGateEvidence.test.ts. Never the main repo or the real queue. The gates are tiny `node -e` scripts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnv } from './helpers/runNode';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
// Green only where the track's file is checked out (the branch has it, the base does not).
const GATE = `node -e "process.exit(require('fs').existsSync('lib/A.ts')?0:1)"`;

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

function project(taskExtra: Record<string, unknown> = {}) {
  // .native: the long form of a Windows 8.3 tmpdir (CI: C:\Users\RUNNER~1\...), as git worktree list prints it.
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-receive-checks-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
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
    ...taskExtra,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, gates: { quick: [GATE] } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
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
  const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks[0];
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(f, later, later);
  };
  const worktrees = () =>
    g(['worktree', 'list', '--porcelain'])
      .split(/\r?\n/)
      .filter((l) => l.startsWith('worktree '))
      .map((l) => path.resolve(l.slice('worktree '.length)));
  // The track's last steps: detach (git switch --detach, as the protocol says), then its worktree is removed.
  const detachAndRemove = () => {
    g(['switch', '-q', '--detach'], worktree);
    g(['worktree', 'remove', '--force', worktree]);
  };
  return { folder, repo, worktree, scratch, g, run, find, report, worktrees, detachAndRemove };
}

describe('receive: a delivered branch held by no worktree (FR-29)', () => {
  it('adds a worktree for the branch, runs prepare-track there, and receives without hand steps', () => {
    const p = project({ done_when: GATE });
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.error).not.toMatch(/no worktree has queue\/A checked out/);
    const made = path.resolve(p.repo, '.claude', 'worktrees', 'queue-A');
    expect(p.worktrees()).toContain(made);
    expect(p.g(['branch', '--show-current'], made)).toBe('queue/A');
    const told = r.out.split(/\r?\n/).filter((l) => /^No worktree held queue\/A/.test(l));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/prepare-track --continue there: READY A/);
    // git prints the folder with forward slashes on Windows, so the line is matched on its end.
    expect(r.out).toMatch(/GATES \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(r.out).toMatch(/DONE COMMAND \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(p.find().gate_check).toMatchObject({ ok: true });
    expect(p.find().done_check).toMatchObject({ ok: true });
    expect(p.find().status).toBe('review');
  });

  it('takes a free folder name when queue-<id> is already there', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    fs.mkdirSync(path.join(p.repo, '.claude', 'worktrees', 'queue-A'), { recursive: true });
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.worktrees()).toContain(path.resolve(p.repo, '.claude', 'worktrees', 'queue-A-2'));
  });

  it('a branch that does not exist still stops with the same message, and no worktree is added', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    p.g(['branch', '-D', 'queue/A']);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error.trim()).toBe('Branch queue/A does not exist.');
    expect(fs.existsSync(path.join(p.repo, '.claude', 'worktrees'))).toBe(false);
    expect(p.find().status).toBe('running');
  });
});
