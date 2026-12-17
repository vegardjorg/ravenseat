// =============================================================
// reentryFlow.test.ts: the re-entry wiring in resume and fill, end to end (REENTRY-WIRE-TEST-1).
//
// lib/parkReentry.js is unit tested (conflictPredict.test.ts, parkReentry.test.ts); this file locks the wiring in
// cli/run.mjs that only a spawned queue.mjs reaches, against a temporary queue and git repo (never the main repo):
//   1. cmdResume: a task back from a park (the `reentry` marker), whose file another task changed on the base since,
//      is synced (clean trial merge: SYNCED, its worktree follows) or gets the conflict recorded (CONFLICT,
//      merge_conflict source reentry, the branch untouched). The holder worktree is found from `git worktree list`.
//   2. fill's catch-up (reenterTasks): a marked running task whose worktree has uncommitted changes prints NOT SYNCED
//      on the first fill only; the second fill sees the same tips (alreadyNoted) and stays quiet.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv } from './fixtures/gitTemplate';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const FILE = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].map((w) => `export const ${w} = 0;`);
const text = (rows: string[]) => rows.join('\n') + '\n';
const withRow = (i: number, row: string) => text(FILE.map((r, j) => (j === i ? row : r)));

/** A temporary repo (base `develop`), queue folder and runner. Each task gets a branch and a worktree that changed its file. */
function setup(tasks: { id: string; status: string; file: string; edit: string }[]) {
  // The long form: on a CI runner os.tmpdir() is an 8.3 short path, and git prints the long one.
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-reentry-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const gitEnv = cleanGitEnv();
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  // The orchestrator's own git calls (the sync's commit-tree) carry no -c identity: the repo has one of its own.
  g(['config', 'user.name', 'queue-test']);
  g(['config', 'user.email', 'queue-test@example.invalid']);
  g(['config', 'core.autocrlf', 'false']); // the worktree's file is compared byte for byte below
  fs.mkdirSync(path.join(repo, 'src'));
  for (const t of tasks) fs.writeFileSync(path.join(repo, t.file), text(FILE));
  g(['add', '--', 'src']);
  g(['commit', '-q', '-m', 'start']);
  const started = new Date(Date.now() - 3_600_000).toISOString();
  const rows: Task[] = [];
  const wts: Record<string, string> = {};
  for (const t of tasks) {
    const wt = path.join(folder, `wt-${t.id}`);
    wts[t.id] = wt;
    g(['branch', `queue/${t.id}`]);
    g(['worktree', 'add', '-q', wt, `queue/${t.id}`]);
    fs.writeFileSync(path.join(wt, t.file), t.edit);
    g(['add', '--', t.file], wt);
    g(['commit', '-q', '-m', `feat: ${t.id}`], wt);
    rows.push({
      id: t.id,
      title: `Task ${t.id}`,
      domain: `dom-${t.id}`,
      class: 'K',
      status: t.status,
      mission: `Mission ${t.id}.`,
      value: 5,
      content_min: 60,
      owned_files: [t.file],
    });
  }
  seedQueue(folder, {
    tasks: rows,
    // The run state no add writes: started on its branch, and the marker a lifted park leaves (logic/focus.js markReentry).
    after: (queue) => {
      for (const x of queue.tasks)
        Object.assign(x, {
          started,
          branch: `queue/${x.id}`,
          migr_block: null,
          scratchpad: scratch,
          reentry: { at: new Date(Date.now() - 60_000).toISOString(), by: 'continue' },
        });
    },
  });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  // No QUEUE_*, RAVENSEAT_* or GIT_* from the machine (helpers/runNode.ts cleanEnvNoGit): only this temporary queue.
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((x) => x.id === id) as Task;
  /** Task B merged on the base: one commit on develop that changes `file`. */
  const mergeOnBase = (file: string, body: string) => {
    fs.writeFileSync(path.join(repo, file), body);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `feat: B (${file})`]);
  };
  return { folder, repo, scratch, wts, g, run, find, mergeOnBase };
}

describe('queue.mjs: the re-entry wiring in resume and fill', () => {
  it('resume syncs a clean branch through its worktree (SYNCED) and records a conflicting one (CONFLICT)', () => {
    const q = setup([
      { id: 'A', status: 'review', file: 'src/a.ts', edit: withRow(0, 'export const one = 1;') },
      { id: 'C', status: 'review', file: 'src/c.ts', edit: withRow(0, 'export const one = 1;') },
    ]);
    // B merges on the base: a.ts on another row (the trial merge is clean), c.ts on the same row (it conflicts).
    q.mergeOnBase('src/a.ts', withRow(7, 'export const eight = 8;'));
    q.mergeOnBase('src/c.ts', withRow(0, 'export const one = 2;'));
    const base = q.g(['rev-parse', 'develop']);
    fs.writeFileSync(path.join(q.scratch, 'findings.md'), 'FINDINGS H=1 M=0 L=0\n- H1 src/a.ts:1 the value');

    // Clean: the base is merged in as a merge commit; the worktree that holds the branch moves with it (ff-only).
    const tipA = q.g(['rev-parse', 'queue/A']);
    const a = q.run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(q.scratch, 'findings.md'), '--new-agent');
    expect(a.error).toBe('');
    expect(a.code).toBe(0);
    expect(a.out).toMatch(/^SYNCED A: 1 file\(s\) from develop \(merge commit [0-9a-f]{12} on queue\/A\)\.$/m);
    const newA = q.g(['rev-parse', 'queue/A']);
    expect(newA).not.toBe(tipA);
    expect(q.g(['rev-parse', 'queue/A^1'])).toBe(tipA);
    expect(q.g(['rev-parse', 'queue/A^2'])).toBe(base);
    expect(q.g(['rev-parse', 'HEAD'], q.wts.A)).toBe(newA);
    expect(fs.readFileSync(path.join(q.wts.A, 'src', 'a.ts'), 'utf8')).toBe(
      text(FILE.map((r, j) => (j === 0 ? 'export const one = 1;' : j === 7 ? 'export const eight = 8;' : r))),
    );
    expect(q.g(['status', '--porcelain'], q.wts.A)).toBe('');
    expect(q.find('A').reentry).toBeUndefined();
    expect(q.find('A').merge_conflict).toBeUndefined();

    // Conflict: the branch and its worktree are left as they are; the conflict is on the task for the round's brief.
    const tipC = q.g(['rev-parse', 'queue/C']);
    const c = q.run('resume', 'C', '--reason', 'fix', '--findings-file', path.join(q.scratch, 'findings.md'), '--new-agent');
    expect(c.error).toBe('');
    expect(c.code).toBe(0);
    expect(c.out).toMatch(/^CONFLICT C: develop changed its file\(s\) since it was parked, and the trial merge conflicts in src\/c\.ts\./m);
    expect(c.out).not.toMatch(/^SYNCED C/m);
    expect(q.g(['rev-parse', 'queue/C'])).toBe(tipC);
    expect(q.g(['rev-parse', 'HEAD'], q.wts.C)).toBe(tipC);
    const mc = q.find('C').merge_conflict as Record<string, unknown> & { files: { file: string }[] };
    expect(mc).toMatchObject({ source: 'reentry', tip_sha: tipC, base_sha: base });
    expect(mc.files.map((f) => f.file)).toEqual(['src/c.ts']);
  });

  it('fill prints NOT SYNCED for a marked task with a dirty worktree on the first fill only', () => {
    const q = setup([{ id: 'D', status: 'running', file: 'src/d.ts', edit: withRow(0, 'export const one = 1;') }]);
    q.mergeOnBase('src/d.ts', withRow(7, 'export const eight = 8;'));
    // The agent's uncommitted work in the worktree that holds the branch: never touched.
    fs.writeFileSync(path.join(q.wts.D, 'src', 'notes.ts'), 'export const wip = true;\n');
    const tipD = q.g(['rev-parse', 'queue/D']);
    const base = q.g(['rev-parse', 'develop']);

    const first = q.run('fill', '--scratchpad', q.scratch);
    expect(first.out).toMatch(/^NOT SYNCED D: .* has 1 uncommitted change\(s\), so it is not touched; develop changed 1 of its file\(s\)/m);
    expect(q.g(['rev-parse', 'queue/D'])).toBe(tipD);
    expect(fs.existsSync(path.join(q.wts.D, 'src', 'notes.ts'))).toBe(true);
    // The marker stays (the next resume checks again), noted with the tips it was seen at.
    expect(q.find('D').reentry).toMatchObject({ noted: { state: 'dirty', tip_sha: tipD, base_sha: base } });

    // Same branch tip and base tip: the second fill says nothing about D.
    const second = q.run('fill', '--scratchpad', q.scratch);
    expect(second.out).not.toMatch(/NOT SYNCED D/);
    expect(`${second.out}\n${second.error}`).not.toMatch(/^(SYNCED|CONFLICT|NOTE) D/m);
    expect(q.g(['rev-parse', 'queue/D'])).toBe(tipD);
    expect(q.find('D').reentry).toMatchObject({ noted: { state: 'dirty', tip_sha: tipD, base_sha: base } });
  });
});
