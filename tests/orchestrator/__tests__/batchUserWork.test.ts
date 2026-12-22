// =============================================================
// batchUserWork.test.ts: merge --batch checks the user's own work in the main checkout before any gate runs, and again
// before its fast-forward (LOG-11, BATCH-USERWORK-1).
//
// Why: the batch matched dirty paths exactly, so an incoming file under a wholly untracked folder ("?? newdir/") passed
// the check, the batch gate ran, and the fast-forward failed after it; staged changes were not checked at all. The solo
// merge has one check for both (lib/mergeUserWork.js checkUserWork) with its own texts.
// Locks: (1) a staged change stops merge --batch before any gate with the solo merge's text, nothing moves; (2) an
// uncommitted change in a file a batch task changes stops it the same way; (3) an untracked file a task adds, inside an
// untracked folder, stops it before any gate; (4) another file in that folder does not; (5) work that appears after
// the gate stops the fast-forward, keeps the green batch, and `merge --batch --resume` lands it once settled.
// BATCH-RECHECK-1, the queue's side of the same look before the fast-forward (its rules: lib/__tests__/batchRecheck.test.ts):
// (6) a task parked while the gate runs does not land, the output names it and why, and the rest is gated once more and
// lands; (7) a task with a new commit does not land, also through a merge lock held for a moment, and a rest too small
// for a batch stays in review with its own next command; (8) a high report or a newly required review that arrives while
// the gate runs stops its task; (9) the merge lock taken, given back and taken again in one process still records a signal.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT), the gate an injected runner (QUEUE_MERGE_RUNNING).
// =============================================================
/* e2e-ok: runs merge --batch as a process in temporary repos */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seedQueue } from './helpers/seedQueue';

const RI = createRequire(import.meta.url)('../../../plugin/scripts/orchestrator/lib/reviewItems.js');

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const MERGE_LOCK = path.resolve(path.dirname(QUEUE), 'lib', 'mergeLock.js');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** spawnSync's result without blocking the worker. */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number }) {
  const { timeout, ...rest } = options;
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    // hermetic-env: options.env is required by this helper's signature and goes in through `rest` (every caller passes cleanEnv)
    const child = spawn(cmd, args, { ...rest, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr + String(e) }); });
    child.on('close', (status) => { if (timer) clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

/** The environment a child gets: the test identity, and none of the caller's GIT_* or QUEUE_* settings. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'queue-test',
    GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test',
    GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

/**
 * A temporary project on develop with tracks in review and an injected green gate that notes each step it runs. When
 * the file `dirty-at-gate` names a path, the batch gate writes that file into the main checkout (work that appears
 * while the gate runs). `atGate` is done once, while the first batch gate runs: `patch` sets fields on tasks in
 * queue.json, `commitOn` puts a new commit on that task's branch, `append` adds text to files (a reviewer's report), and
 * `holdLock` takes the merge lock for the test's own live process (the test gives it back). `extra` goes over the config.
 */
function project(extra: Record<string, unknown> = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-userwork-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  g(['add', '--', 'shared.txt']);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Task[] = [];
  const writeQueue = () =>
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
      identity: { allow: ['queue-test@example.invalid'] },
      ...extra,
    }),
  );
  const steps = path.join(folder, 'steps.log');
  const dirtyAt = path.join(folder, 'dirty-at-gate');
  const spec = path.join(folder, 'at-gate.json');
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runnerFile,
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { spawnSync } from 'node:child_process';",
      "import { createRequire } from 'node:module';",
      `const [folder, repo, spec, lock, ID] = ${JSON.stringify([folder, repo, spec, MERGE_LOCK, ID])};`,
      "const git = (...args) => spawnSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8' }).stdout.trim();",
      'export default ({ step }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, step + '\\n');`,
      `  const dirtyAt = ${JSON.stringify(dirtyAt)};`,
      "  if (step === 'batch-gate' && fs.existsSync(dirtyAt)) {",
      "    const rel = fs.readFileSync(dirtyAt, 'utf8').trim();",
      '    fs.rmSync(dirtyAt);',
      `    fs.writeFileSync(path.join(${JSON.stringify(repo)}, rel), 'the user\\'s own work\\n');`,
      '  }',
      "  if (step === 'batch-gate' && fs.existsSync(spec)) {",
      "    const x = JSON.parse(fs.readFileSync(spec, 'utf8'));",
      '    fs.rmSync(spec);',
      "    const file = path.join(folder, 'queue.json');",
      "    const q = JSON.parse(fs.readFileSync(file, 'utf8'));",
      '    for (const t of q.tasks) Object.assign(t, x.patch?.[t.id] ?? {});',
      '    fs.writeFileSync(file, JSON.stringify(q));',
      '    if (x.commitOn) {',
      "      const ref = 'refs/heads/queue/' + x.commitOn;",
      "      git('update-ref', ref, git('commit-tree', ref + '^{tree}', '-p', ref, '-m', 'more work'));",
      '    }',
      '    for (const [f, text] of x.append ?? []) {',
      '      fs.mkdirSync(path.dirname(f), { recursive: true });',
      '      fs.appendFileSync(f, text);',
      '    }',
      "    if (x.holdLock) createRequire(import.meta.url)(lock).acquire(folder, { task: 'SOLO', command: 'merge', pid: process.ppid, retryMs: 0 });",
      '  }',
      "  return { code: 0, out: 'ALL GREEN' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5',
    QUEUE_WAIT: 'off',
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'),
    QUEUE_MERGE_RUNNING: runnerFile,
  });
  const run = async (...args: string[]) => {
    const r = await spawnAsync(process.execPath, [QUEUE, ...args], { env, cwd: repo, timeout: 200_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const ranSteps = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '').split('\n').filter(Boolean);
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  /** A track in review: branch queue/<id> from develop with the files committed, its quick gate green on its tip. */
  const track = (id: string, files: Record<string, string>) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    g(['add', '--', ...Object.keys(files)]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
    } as Task);
    writeQueue();
    return tip;
  };
  const write = (rel: string, text = 'mine\n') => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const start = g(['rev-parse', 'develop']);
  const atGate = (x: { patch?: Record<string, Partial<Task>>; commitOn?: string; holdLock?: boolean; append?: [string, string][] }) => fs.writeFileSync(spec, JSON.stringify(x));
  /** The subjects on develop since the start, first parents only, oldest first. */
  const landed = () => g(['log', '--first-parent', '--format=%s', `${start}..develop`]).split('\n').filter(Boolean).reverse();
  /** Sets fields on a task before the run. */
  const patch = (id: string, fields: Record<string, unknown>) => {
    Object.assign(tasks.find((t) => t.id === id) as Task, fields);
    writeQueue();
  };
  return { folder, repo, g, run, ranSteps, find, track, patch, write, dirtyAt, atGate, landed, start };
}

/**
 * A reviewer-security report on `task` for its commit `sha`, round 1, as the files the real reader finds: the agent's
 * done row in the time log and its transcript (each [file, text to append]).
 */
function report(folder: string, x: { task: string; sha: string; agent: string; time: string; findings: string }): [string, string][] {
  const row = { time: x.time, wave: 'queue', track: x.task, event: 'done', agent_id: x.agent, agent_type: 'reviewer-security', tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' };
  const mission = RI.reviewerMessage(`rev-${x.task}/reviewer-reviewer-security.md`, RI.bindingLine({ sha: x.sha, round: 1 }));
  const said = { type: 'assistant', message: { content: [{ type: 'text', text: x.findings }] } };
  return [
    [path.join(folder, 'transcripts', 'sess-1', 'subagents', `agent-${x.agent}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: mission } })}\n${JSON.stringify(said)}\n`],
    [path.join(folder, 'times.jsonl'), `${JSON.stringify(row)}\n`],
  ];
}

const batchSteps = (p: ReturnType<typeof project>) => p.ranSteps().filter((s) => s.startsWith('batch-'));

describe('LOG-11 / BATCH-USERWORK-1: merge --batch checks the checkout before any gate', { concurrent: true, timeout: 240_000 }, () => {
  it('a staged change stops the batch before any gate, with the solo merge text; nothing moves', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('a.txt', 'staged by the user\n');
    p.g(['add', '--', 'a.txt']);
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('Not merged: the checkout has staged changes that are not committed: a.txt');
    expect(r.out).toContain('Nothing was touched.');
    expect(batchSteps(p)).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
    expect(p.find('A').status).toBe('review');
  });

  it('uncommitted work in a tracked file a batch task changes stops it before any gate', async () => {
    const p = project();
    p.track('A', { 'shared.txt': 'from A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('shared.txt', 'the user edits it\n');
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('Not merged: the batch (A, B) changes files that have uncommitted work in this checkout: shared.txt');
    expect(batchSteps(p)).toEqual([]);
    expect(fs.readFileSync(path.join(p.repo, 'shared.txt'), 'utf8')).toBe('the user edits it\n');
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
  });

  it('an incoming file under a wholly untracked folder stops the batch before any gate', async () => {
    const p = project();
    p.track('A', { 'newdir/x.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('newdir/x.txt');
    // git status names the folder once ("?? newdir/"): the clash is behind that entry.
    expect(p.g(['status', '--porcelain'])).toBe('?? newdir/');
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('changes files that have uncommitted work in this checkout: newdir/x.txt (untracked)');
    expect(batchSteps(p)).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
  });

  it('another file in the same untracked folder is no conflict: the batch lands', async () => {
    const p = project();
    p.track('A', { 'newdir/x.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('newdir/y.txt');
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('BATCH DONE');
    expect(fs.readFileSync(path.join(p.repo, 'newdir', 'y.txt'), 'utf8')).toBe('mine\n');
    expect(p.find('A').status).toBe('done');
  });

  it('work that appears during the gate stops the fast-forward, keeps the green batch, and --resume lands it', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    fs.writeFileSync(p.dirtyAt, 'a.txt');
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('changes files that have uncommitted work in this checkout: a.txt (untracked)');
    expect(r.out).toMatch(/The green batch is kept: \S*\s?merge --batch --resume lands it/);
    expect(batchSteps(p)).toEqual(['batch-gate']);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(true);
    fs.rmSync(path.join(p.repo, 'a.txt'));
    const again = await p.run('merge', '--batch', '--resume');
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('BATCH DONE');
    expect(batchSteps(p)).toEqual(['batch-gate']);
    expect(p.find('A').status).toBe('done');
  });
});

type Lock = {
  ML: { acquire: (...args: unknown[]) => { ok: boolean; lock?: unknown }; release: (folder: unknown, lock: unknown) => void };
  takeMergeLock: (id: string, x: { resume: boolean }) => { release: () => void; onSignal: ((sig: string) => void) | null };
};

describe('BATCH-RECHECK-1: the merge lock taken, given back and taken again in one process', () => {
  it('a signal after the second take records the interruption and frees the second lock; the first one left no handler', async () => {
    const LOCK = (await import('../../../plugin/scripts/orchestrator/cli/merge/lock.mjs')) as unknown as Lock;
    // The lock file and process.exit are stubbed: nothing is written, and the signal's handlers are called as node would.
    const freed: unknown[] = [];
    let n = 0;
    const names = ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const before = new Map(names.map((name) => [name, process.listeners(name as 'SIGINT') as unknown[]]));
    const added = (name: (typeof names)[number]) =>
      (process.listeners(name as 'SIGINT') as unknown as (() => void)[]).filter((f) => !before.get(name)?.includes(f));
    const stubs = [
      vi.spyOn(LOCK.ML, 'acquire').mockImplementation(() => ({ ok: true, lock: `lock ${++n}` })),
      vi.spyOn(LOCK.ML, 'release').mockImplementation((_folder, lock) => { freed.push(lock); }),
      vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); }),
    ];
    try {
      const first = LOCK.takeMergeLock('--batch', { resume: false });
      first.release();
      for (const name of names) expect(added(name), name).toEqual([]);

      const second = LOCK.takeMergeLock('--batch', { resume: false });
      const heard: string[] = [];
      second.onSignal = (sig) => { heard.push(sig); };
      expect(() => { for (const f of added('SIGINT')) f(); }).toThrow('exit 130');
      expect(heard).toEqual(['SIGINT']);
      expect(freed).toEqual(['lock 1', 'lock 2']);
    } finally {
      for (const name of names) for (const f of added(name)) process.off(name, f);
      for (const s of stubs) s.mockRestore();
    }
  });
});

describe('BATCH-RECHECK-1: merge --batch looks at each task again right before it lands', { concurrent: true, timeout: 240_000 }, () => {
  it('a task parked while the gate ran does not land; the rest is gated again without it and lands', async () => {
    const p = project();
    for (const id of ['A', 'B', 'C']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    p.atGate({ patch: { A: { parked: { by: 'owner', at: '2026-01-02T00:00:00.000Z', reason: 'two open findings' } } } });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(p.landed(), r.out).toEqual(["Merge branch 'queue/B' into develop", "Merge branch 'queue/C' into develop"]);
    expect(r.out).toMatch(/NOT MERGED A: held in review by owner since [^\n]*: two open findings/);
    expect(r.out).toMatch(/B, C: the gate runs once more, without A/);
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code, r.out).toBe(0);
    expect(batchSteps(p)).toEqual(['batch-gate', 'batch-gate']);
    expect(p.find('A').status).toBe('review');
    for (const id of ['B', 'C']) expect(p.find(id).status).toBe('done');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
  });

  it('a high report and a newly required review that arrive while the gate runs stop their tasks; the rest is gated again and lands', async () => {
    // missingStop: a chosen reviewer with no report stops a merge (the default only warns, in the batch as in the solo merge).
    const p = project({ review: { missingStop: true } });
    const tip = Object.fromEntries(['A', 'B', 'C', 'D'].map((id) => [id, p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` })]));
    const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
    const chosen = (id: string) => ({ review_reviewers: ['reviewer-security'], review_at: ago(60), review_sha: tip[id] });
    p.patch('A', chosen('A'));
    for (const [f, text] of report(p.folder, { task: 'A', sha: tip.A, agent: 'a1', time: ago(30), findings: 'FINDINGS H=0 M=0 L=0' })) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.appendFileSync(f, text);
    }
    p.atGate({
      patch: { B: chosen('B') },
      append: report(p.folder, { task: 'A', sha: tip.A, agent: 'a2', time: ago(10), findings: 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ a.txt:1 | no check' }),
    });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C', 'D');
    expect(p.landed(), r.out).toEqual(["Merge branch 'queue/C' into develop", "Merge branch 'queue/D' into develop"]);
    for (const id of ['A', 'B']) {
      expect(r.out).toMatch(new RegExp(`NOT MERGED ${id}: the review gate is not met`));
      expect(p.find(id).status).toBe('review');
    }
    expect(r.out).toMatch(/C, D: the gate runs once more, without A, B/);
    expect(p.find('A').review_items, 'the report is recorded as items').toHaveLength(1);
    expect(batchSteps(p)).toEqual(['batch-gate', 'batch-gate']);
  });

  it('a new commit while the gate ran keeps the task out, after waiting for a merge lock held for a moment; nothing lands', async () => {
    const p = project();
    for (const id of ['A', 'B']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    p.atGate({ commitOn: 'B', holdLock: true });
    const lock = path.join(p.folder, '.mergeLock');
    let seen = false;
    const poll = setInterval(() => {
      if (seen || !fs.existsSync(lock)) return;
      seen = true;
      setTimeout(() => fs.rmSync(lock, { recursive: true, force: true }), 1500);
    }, 50);
    const r = await p.run('merge', '--batch', 'A', 'B');
    clearInterval(poll);
    expect(r.out).toMatch(/The merge lock is held by merge SOLO [^\n]*waiting up to \d+ s/);
    expect(r.out).toMatch(/NOT MERGED B: its branch has new commits since the gate/);
    expect(r.out).toMatch(/A stays in review[^\n]*merge A/);
    expect(r.code).toBe(1);
    expect(p.landed()).toEqual([]);
    expect(batchSteps(p)).toEqual(['batch-gate']);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
    expect(fs.existsSync(lock)).toBe(false);
  });
});
