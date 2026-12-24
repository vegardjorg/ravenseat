// =============================================================
// batchMerge.test.ts: `ravenseat merge --batch` (BM-2, lib/batchMerge.js, cli/merge.mjs cmdMergeBatch).
//
// Locks: (1) red first: three ordinary merges cost three gate runs; the same three tasks with --batch cost one, and the
// base's first-parent line has one "Merge branch 'queue/<id>'" commit per task, each task done with its own
// merge_commit; (2) pushBatch counts each task, push-check sees no external commit, and `ravenseat undo <id>` reverts
// only that task; (3) a red batch: main stays untouched while the culprit is searched with only the red files, the
// culprit gets an open gate-red block and stays in review, and the rest lands after one more gate; a red base blames no
// task and lands nothing; (4) a textual conflict moves the later task to the next batch and the batch goes on, while an
// append-only file (CHANGELOG.md) is merged as the union of both sides. The pure rules (eligibility, the
// parsers, the culprit search, the verdict and auto-merge rules, ...) are in batchMerge.unit.test.ts (TEST-TOP-SLOW-1).
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and repo (QUEUE_GIT) with an injected runner
// (QUEUE_MERGE_RUNNING) for the gate and the file runs. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const G = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const MERGE_LOCK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'mergeLock.js');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

/**
 * spawnSync's result, without blocking the worker (TEST-HEAVY-1): each test builds its own temporary project, so the
 * describes run concurrently and their queue.mjs children run side by side. `timeout` kills the child as spawnSync did.
 */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number; encoding?: string }) {
  const { timeout, encoding: _encoding, ...rest } = options;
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
// The tests wait on child processes, not on this worker's CPU: more of them at once than vitest's default 5. Read when
// the run starts, after this file is collected; reset by vitest after the file. LOAD-3 (owner 11.12): 6, not 32 (see
// queueBaseGate.test.ts: 32 at once in the heavy files reached about 575 node processes and 1 GB free).
vi.setConfig({ maxConcurrency: 3 });

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** The environment a child gets: the test identity, and none of the caller's GIT_* or QUEUE_* settings. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_)/.test(k)) continue;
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

// ---- A track's commit without a process (TEST-TOP-SLOW-2) ---------------------------------------------------------------
// track() ran five git calls (switch, add, commit, switch, rev-parse) with execFileSync: on Windows 0.1 to 0.2 s each, and
// blocking, so the tests running beside it stood still too. The same blobs, trees, commit and branch are written here.

/** Writes a loose object as git does and returns its id. */
function writeObject(repo: string, type: 'blob' | 'tree' | 'commit', body: Buffer): string {
  const data = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
  const sha = createHash('sha1').update(data).digest('hex');
  const file = path.join(repo, '.git', 'objects', sha.slice(0, 2), sha.slice(2));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, deflateSync(data));
  }
  return sha;
}
/** MERGE-GIT-ONCE-1: what the writers below need of the template repo, said when it is not there (never a bare ENOENT). */
const notLoose = (what: string, repo: string) =>
  new Error(
    `${what} in ${repo}. These tests write each track's commit by hand (writeObject), which needs loose sha1 objects and loose refs: ` +
      'the template repo is packed (gc, pack-refs, reftable) or has another object format (sha256). Keep fixtures/gitTemplate.ts loose and sha1, or let track() commit with git.',
  );
/** The body of a loose object (these small repos are never packed: notLoose says so when one is). */
function readObject(repo: string, sha: string): Buffer {
  const file = path.join(repo, '.git', 'objects', sha.slice(0, 2), sha.slice(2));
  if (!/^[0-9a-f]{40}$/.test(sha)) throw notLoose(`"${sha}" is not a sha1 object id`, repo);
  if (!fs.existsSync(file)) throw notLoose(`object ${sha} is no loose object`, repo);
  const data = inflateSync(fs.readFileSync(file));
  return data.subarray(data.indexOf(0) + 1);
}
/** The tree `sha` (null: empty) with `files` (path parts, text) added or replaced; returns the new tree's id. */
function treeWith(repo: string, sha: string | null, files: [string[], string][]): string {
  const entries = new Map<string, { mode: string; sha: string }>();
  const body = sha ? readObject(repo, sha) : Buffer.alloc(0);
  for (let i = 0; i < body.length; ) {
    const nul = body.indexOf(0, i);
    const [mode, ...name] = body.toString('utf8', i, nul).split(' ');
    entries.set(name.join(' '), { mode, sha: body.toString('hex', nul + 1, nul + 21) });
    i = nul + 21;
  }
  for (const name of new Set(files.map(([parts]) => parts[0]))) {
    const here = files.filter(([parts]) => parts[0] === name);
    const file = here.find(([parts]) => parts.length === 1);
    const old = entries.get(name);
    if (file) entries.set(name, { mode: '100644', sha: writeObject(repo, 'blob', Buffer.from(file[1])) });
    else entries.set(name, { mode: '40000', sha: treeWith(repo, old?.mode === '40000' ? old.sha : null, here.map(([parts, text]) => [parts.slice(1), text])) });
  }
  // git's order: by bytes, a folder as if its name ended in "/".
  const key = ([name, e]: [string, { mode: string }]) => Buffer.from(e.mode === '40000' ? `${name}/` : name);
  const sorted = [...entries].sort((a, b) => Buffer.compare(key(a), key(b)));
  return writeObject(repo, 'tree', Buffer.concat(sorted.flatMap(([name, e]) => [Buffer.from(`${e.mode} ${name}\0`), Buffer.from(e.sha, 'hex')])));
}
/** Branch `branch` from develop with one commit of `files`; the checkout stays on develop. Returns the commit. */
function commitOnBranch(repo: string, branch: string, files: Record<string, string>, message: string): string {
  const develop = path.join(repo, '.git', 'refs', 'heads', 'develop');
  if (!fs.existsSync(develop)) throw notLoose('refs/heads/develop is no loose ref', repo);
  const parent = fs.readFileSync(develop, 'utf8').trim();
  const parentTree = /^tree ([0-9a-f]{40})$/m.exec(readObject(repo, parent).toString('utf8'))?.[1] as string;
  const tree = treeWith(repo, parentTree, Object.entries(files).map(([f, text]) => [f.split('/'), text]));
  const who = `queue-test <queue-test@example.invalid> ${Math.floor(Date.now() / 1000)} +0000`;
  const sha = writeObject(repo, 'commit', Buffer.from(`tree ${tree}\nparent ${parent}\nauthor ${who}\ncommitter ${who}\n\n${message}\n`));
  const ref = path.join(repo, '.git', 'refs', 'heads', ...branch.split('/'));
  fs.mkdirSync(path.dirname(ref), { recursive: true });
  fs.writeFileSync(ref, `${sha}\n`, { flag: 'wx' });
  return sha;
}

/**
 * A temporary project on develop, gates set up (quick), base gate off, the injected runner logging every step. The test
 * identity (queue-test@example.invalid) is in identity.allow, as the owner would allow it (RV-BM1: the batch runs the
 * solo merge's identity guard). `extra` is merged over the config (a key set to null is left out).
 */
function project(extra: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batch-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  copyRepo(repo, { branch: 'develop', files: { 'shared.txt': 'base\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n' }, message: 'start', gitConfig: { 'gc.auto': '0', 'maintenance.auto': 'false' } });
  const start = g(['rev-parse', 'develop']);
  const tasks: Task[] = [];
  const writeQueue = () =>
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks }),
    );
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  const cfg: Record<string, unknown> = {
    baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
    identity: { allow: ['queue-test@example.invalid'] },
    ...extra,
  };
  for (const [k, v] of Object.entries(cfg)) if (v === null) delete cfg[k];
  fs.writeFileSync(configFile, JSON.stringify(cfg));
  const steps = path.join(folder, 'steps.log');
  const runner = path.join(folder, 'runner.mjs');
  // The gate is red on a commit whose tree has broken.txt; the red file is test/broken.test.ts.
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      "import { createRequire } from 'node:module';",
      `const ID = ${JSON.stringify(ID)};`,
      'export default ({ step, cmd, args, tip }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, step + '\\n');`,
      '  const repo = process.env.QUEUE_GIT;',
      "  if (step === 'merge') {",
      "    const r = spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' });",
      "    return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '  }',
      "  if (step === 'gates') return { code: 0, out: 'ALL GREEN' };",
      "  if (step === 'batch-gate' || step === 'batch-files') {",
      // RV-BM2: a log left from an earlier batch at the moment the gate starts is noted; gate-result.json forces a step's
      // result ({ "batch-gate": { code, out } }) or the out of a red gate ({ redOut }).
      "    const li = (args ?? []).indexOf('--log');",
      `    if (li >= 0 && fs.existsSync(args[li + 1])) fs.appendFileSync(${JSON.stringify(steps)}, 'stale-log\\n');`,
      // GATE-LOGS-TIDY-1 (KS-S33 r1): the --log path each gate run gets, one per line, so a test sees where the log goes.
      `    if (li >= 0) fs.appendFileSync(${JSON.stringify(path.join(folder, 'gate-log-paths.txt'))}, args[li + 1] + '\\n');`,
      `    const forcedFile = ${JSON.stringify(path.join(folder, 'gate-result.json'))};`,
      "    const forced = fs.existsSync(forcedFile) ? JSON.parse(fs.readFileSync(forcedFile, 'utf8')) : {};",
      // EX-S10 (BM-2 L3): { moveBase: true } puts a commit on develop while the batch gate runs (the base moves mid-batch).
      "    if (step === 'batch-gate' && forced.moveBase) {",
      "      const c = spawnSync('git', ['-C', repo, ...ID, 'commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'moved mid-batch'], { encoding: 'utf8' }).stdout.trim();",
      "      spawnSync('git', ['-C', repo, 'update-ref', 'refs/heads/develop', c]);",
      '    }',
      // BM-LOCK-SHORT-1: { probeLock: true } has a second process try the merge lock while the batch gate runs (it
      // writes ok or held to lock-probe.txt and gives a taken lock back); { holdLock: true } leaves the lock held by a
      // live process other than the batch's (the test worker), as a solo merge running its own gates would.
      "    if (step === 'batch-gate' && forced.probeLock) {",
      `      spawnSync(process.execPath, [${JSON.stringify(path.join(folder, 'probe.cjs'))}, process.env.QUEUE_FOLDER, ${JSON.stringify(path.join(folder, 'lock-probe.txt'))}]);`,
      '    }',
      "    if (step === 'batch-gate' && forced.holdLock && !fs.existsSync(process.env.QUEUE_FOLDER + '/.mergeLock')) {",
      `      const ML = createRequire(import.meta.url)(${JSON.stringify(MERGE_LOCK)});`,
      "      ML.acquire(process.env.QUEUE_FOLDER, { task: 'SOLO', command: 'merge', pid: process.ppid, retryMs: 0 });",
      '    }',
      '    if (forced[step]) return forced[step];',
      "    const broken = spawnSync('git', ['-C', repo, 'cat-file', '-e', tip + ':broken.txt']).status === 0;",
      "    if (!broken) return { code: 0, out: 'ALL GREEN' };",
      "    if (step === 'batch-gate' && forced.redOut != null) return { code: 1, out: forced.redOut };",
      "    return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\nRed test files (1): test/broken.test.ts. Run only them: npx vitest run test/broken.test.ts\\n' };",
      '  }',
      "  const r = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '};',
      '',
    ].join('\n'),
  );
  // BM-LOCK-SHORT-1: the second process of { probeLock } (see the runner): one try at the merge lock, no retry.
  fs.writeFileSync(
    path.join(folder, 'probe.cjs'),
    [
      `const ML = require(${JSON.stringify(MERGE_LOCK)});`,
      "const got = ML.acquire(process.argv[2], { task: 'PROBE', command: 'merge', retryMs: 0 });",
      'if (got.ok) ML.release(process.argv[2], got.lock);',
      "require('node:fs').appendFileSync(process.argv[3], (got.ok ? 'ok' : 'held') + '\\n');",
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
    QUEUE_MERGE_RUNNING: runner,
    QUEUE_LOAD: 'free=100,cpu=5',
    QUEUE_WAIT: 'off',
    // MB-1: the run times of the cost verdict come from this file only, never the caller's log.
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'),
  });
  const run = async (...args: string[]) => {
    const r = await spawnAsync(process.execPath, [QUEUE, ...args], { env, cwd: repo, timeout: 120_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const ranSteps = () => {
    const t = fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '';
    fs.rmSync(steps, { force: true });
    return t.split('\n').filter(Boolean);
  };
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  /** A track in review: branch queue/<id> from develop with the files committed, receive's gate green on its tip. */
  const track = (id: string, files: Record<string, string>) => {
    const tip = commitOnBranch(repo, `queue/${id}`, files, `feat: ${id}`);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
    } as Task);
    writeQueue();
    return tip;
  };
  const firstParent = () =>
    g(['log', '--first-parent', '--format=%s', `${start}..develop`]).split('\n').filter(Boolean).reverse();
  /** RV-BM2: forces the injected gate's results (see the runner). */
  const force = (spec: Record<string, unknown>) => fs.writeFileSync(path.join(folder, 'gate-result.json'), JSON.stringify(spec));
  return { folder, repo, g, run, ranSteps, find, track, start, firstParent, tasks, writeQueue, env, force };
}

/**
 * A project of its own in which `merge --batch` has landed `ids` (<id>.txt each), with that run's result. The batch is
 * merged for real once per set; every test that only starts from it gets a copy of the repo and the queue's files
 * (TEST-TOP-SLOW-2: a batch merge is about 60 git processes). The files that name the folder stay the project's own.
 */
type Landed = { p: ReturnType<typeof project>; r: { code: number | null; out: string }; gitCalls: string[] };
const landedOnce = new Map<string, Promise<Landed>>();
/** MERGE-GIT-ONCE-1: every git process of that run, by git's own trace (one file per process; a git started by git is left out). */
function gitCallsIn(folder: string): string[] {
  return fs.readdirSync(folder).flatMap((f) => {
    const start = fs.readFileSync(path.join(folder, f), 'utf8').split('\n').find((l) => l.includes('"event":"start"'));
    const row = start ? (JSON.parse(start) as { sid: string; argv: string[] }) : null;
    return row && !row.sid.includes('/') ? [row.argv.slice(1).join(' ')] : [];
  });
}
function landedRun(ids: string[]): Promise<Landed> {
  const key = ids.join(' ');
  if (!landedOnce.has(key))
    landedOnce.set(key, (async () => {
      const p = project();
      for (const id of ids) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
      const trace = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batch-trace-'));
      temporary.push(trace);
      p.env.GIT_TRACE2_EVENT = trace;
      const r = await p.run('merge', '--batch');
      delete p.env.GIT_TRACE2_EVENT;
      return { p, r, gitCalls: gitCallsIn(trace) };
    })());
  return landedOnce.get(key) as Promise<Landed>;
}
async function landedProject(ids: string[]) {
  const { p: from, r } = await landedRun(ids);
  const p = project();
  fs.rmSync(p.repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const own = new Set(['runner.mjs', 'probe.cjs', 'queue.config.json']);
  for (const f of fs.readdirSync(from.folder)) if (!own.has(f)) fs.cpSync(path.join(from.folder, f), path.join(p.folder, f), { recursive: true });
  p.tasks.push(...structuredClone(from.tasks));
  return { p, r };
}

describe('merge --batch: one gate run for N merges (red first)', { concurrent: true, timeout: 240_000 }, () => {
  it('three ordinary merges cost three gate runs; the same three with --batch cost one, with one merge commit per task', async () => {
    const solo = project();
    solo.track('A', { 'a.txt': 'A\n' });
    solo.track('B', { 'b.txt': 'B\n' });
    solo.track('C', { 'c.txt': 'C\n' });
    for (const id of ['A', 'B', 'C']) expect((await solo.run('merge', id, '--without-fill')).code).toBe(0);
    expect(solo.ranSteps().filter((s) => s === 'gates')).toHaveLength(3);

    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toContain('BATCH DONE: 3 task(s)');
    expect(r.code).toBe(0);
    const ran = p.ranSteps();
    expect(ran.filter((s) => s === 'batch-gate')).toHaveLength(1);
    expect(ran.filter((s) => s === 'gates')).toHaveLength(0);
    expect(p.firstParent()).toEqual([
      "Merge branch 'queue/A' into develop",
      "Merge branch 'queue/B' into develop",
      "Merge branch 'queue/C' into develop",
    ]);
    const shas = p.g(['log', '--first-parent', '--format=%H', `${p.start}..develop`]).split('\n').reverse();
    for (const [i, id] of ['A', 'B', 'C'].entries()) {
      const t = p.find(id);
      expect(t.status).toBe('done');
      expect(t.merge_commit).toBe(shas[i]);
      // An ordinary merge: first parent the line before, second parent the received tip.
      expect(p.g(['rev-parse', `${shas[i]}^2`])).toBe((t.gate_check as { tip: string }).tip);
    }
    expect(p.g(['show', 'develop:c.txt'])).toBe('C');
    // The done record a solo merge writes (set done, then afterMerge's record): one writer of done, per task.
    const a = p.find('A');
    expect(a.t_merge).toEqual(expect.any(String));
    expect((a.verification as { sha: string }).sha).toBe(shas[0]);
    expect(a.changed_files).toEqual(['a.txt']);
    expect(a.diff_lines).toBe(1);
    expect(JSON.stringify(a.remarks)).toContain('merged with ravenseat merge --batch');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
  });

  it("each merge commit carries merge-track's message: the subject and the issue's Refs trailer", async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    (p.tasks.find((t) => t.id === 'A') as Task).issue = { repo: 'acme/tool', number: 12 };
    p.writeQueue();
    expect((await p.run('merge', '--batch')).code).toBe(0);
    const a = p.find('A').merge_commit as string;
    // GITFLOW-1: the batch merge carries the Queue-Task trailer as the solo merge does.
    expect(p.g(['log', '-1', '--format=%B', a])).toBe("Merge branch 'queue/A' into develop\n\nRefs: acme/tool#12\nQueue-Task: A");
    expect(p.g(['log', '-1', '--format=%B', p.find('B').merge_commit as string])).toBe("Merge branch 'queue/B' into develop\n\nQueue-Task: B");
  });

  it('a batch cut off after its gate is finished by merge --batch --resume, and a new batch waits for it', async () => {
    const { p, r: first } = await landedProject(['A', 'B']);
    expect(first.code).toBe(0);
    const tip = p.g(['rev-parse', 'develop']);
    const landed = ['A', 'B'].map((id) => {
      const t = p.find(id);
      return { id, branch: `queue/${id}`, tip: (t.gate_check as { tip: string }).tip, commit: t.merge_commit, head_start: null, diff_lines: 1, name: `${id.toLowerCase()}.txt` };
    });
    // The crash: the state is written and the base has not moved yet (the fast-forward never ran), tasks still in review.
    p.g(['reset', '-q', '--hard', p.start]);
    p.writeQueue();
    const state = {
      task: '--batch', kind: 'batch', base: 'develop', base_before: p.start, tip, gate_runs: 1,
      plan: ['ff', 'verdict', 'done', 'tidy'], steps_done: [], done_ids: [], landed,
    };
    fs.writeFileSync(path.join(p.folder, 'merge-state---batch.json'), JSON.stringify(state));
    const refused = await p.run('merge', '--batch');
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain('merge --batch --resume');
    const r = await p.run('merge', '--batch', '--resume');
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code).toBe(0);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find('A').status).toBe('done');
    expect(p.find('B').status).toBe('done');
    expect(p.find('B').merge_commit).toBe(landed[1].commit);
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
    expect((await p.run('merge', '--batch', '--resume')).out).toContain('No cut-off batch merge');
  });

  it('pushBatch counts each task, push-check sees no external commit, and undo <id> reverts a single task from the batch', async () => {
    const { p, r } = await landedProject(['A', 'B', 'C']);
    expect(r.code).toBe(0);
    const git = G.makeGit(p.repo);
    const batch = PB.readBatch(git, { from: p.start, to: 'develop', prefix: 'queue/' });
    expect(batch.tasks).toEqual(['A', 'B', 'C']);
    const rows = G.classify(git, G.readFirstParents(git, { from: p.start, to: 'develop' }), { from: p.start });
    expect(rows.filter((x: { source: string }) => x.source === 'external')).toEqual([]);

    const u = await p.run('undo', 'B', '--yes');
    expect(u.code).toBe(0);
    expect(fs.existsSync(path.join(p.repo, 'b.txt'))).toBe(false);
    expect(fs.existsSync(path.join(p.repo, 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(p.repo, 'c.txt'))).toBe(true);
    expect(p.find('B').status).toBe('waiting');
    expect(p.find('A').status).toBe('done');
  });
});

// ---- BM-2b L5: the resume on the other bases and a half-done done step (the test above covers only base_before) ------
// A describe of its own: its temp repos run after the one above, not on top of it (each test merges a batch first).
describe('BM-2b L5: merge --batch --resume on a moved base, a base at or past the tip, a half-done done step', { concurrent: true, timeout: 240_000 }, () => {

  /** A batch of `ids` merged for real, then the merge state a cut-off run leaves (`cutOff`), the queue as `p.tasks`. */
  async function landedBatch(ids: string[]) {
    const { p, r } = await landedProject(ids);
    expect(r.code).toBe(0);
    const tip = p.g(['rev-parse', 'develop']);
    const landed = ids.map((id) => {
      const t = p.find(id);
      return { id, branch: `queue/${id}`, tip: (t.gate_check as { tip: string }).tip, commit: t.merge_commit, head_start: null, diff_lines: 1, name: `${id.toLowerCase()}.txt` };
    });
    const stateFile = path.join(p.folder, 'merge-state---batch.json');
    const cutOff = (extra: Record<string, unknown>) =>
      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          task: '--batch', kind: 'batch', base: 'develop', base_before: p.start, tip, gate_runs: 1,
          plan: ['ff', 'verdict', 'done', 'tidy'], steps_done: [], done_ids: [], landed, ...extra,
        }),
      );
    const commitOn = (file: string) => {
      fs.writeFileSync(path.join(p.repo, file), `${file}\n`);
      p.g(['add', '--', file]);
      p.g(['commit', '-q', '-m', `other work: ${file}`]);
      return p.g(['rev-parse', 'develop']);
    };
    return { p, tip, landed, cutOff, stateFile, commitOn };
  }

  it('BM-2b L5: a resume on a base that moved away (the batch not in it) lands nothing, clears the state, the tasks stay in review', async () => {
    const { p, cutOff, stateFile, commitOn } = await landedBatch(['A', 'B']);
    p.g(['reset', '-q', '--hard', p.start]);
    const moved = commitOn('other.txt');
    p.writeQueue();
    cutOff({});
    const r = await p.run('merge', '--batch', '--resume');
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT MERGED: develop is at');
    expect(r.out).toContain('A, B stay in review');
    expect(p.g(['rev-parse', 'develop'])).toBe(moved);
    expect(p.find('A').status).toBe('review');
    expect(p.find('B').status).toBe('review');
    expect(fs.existsSync(stateFile)).toBe(false);
  });

  it('BM-2b L5: a resume on a base already at the tip skips the fast-forward and finishes', async () => {
    // At the tip: the crash came after the fast-forward, before it was recorded.
    const at = await landedBatch(['A', 'B']);
    at.p.writeQueue();
    at.cutOff({});
    const r = await at.p.run('merge', '--batch', '--resume');
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code).toBe(0);
    expect(at.p.g(['rev-parse', 'develop'])).toBe(at.tip);
    expect(at.p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/B' into develop"]);
    for (const [i, id] of ['A', 'B'].entries()) {
      expect(at.p.find(id).status).toBe('done');
      expect(at.p.find(id).merge_commit).toBe(at.landed[i].commit);
    }
    expect(fs.existsSync(at.stateFile)).toBe(false);
  });

  it('BM-2b L5: a resume on a base past the tip (the tip in it) never moves the base back and finishes', async () => {
    // Past it: someone merged on top meanwhile; the base holds the tip, so it is never moved back.
    const past = await landedBatch(['A', 'B']);
    const later = past.commitOn('later.txt');
    past.p.writeQueue();
    past.cutOff({});
    const r2 = await past.p.run('merge', '--batch', '--resume');
    expect(r2.out).toContain('BATCH DONE: 2 task(s)');
    expect(r2.code).toBe(0);
    expect(past.p.g(['rev-parse', 'develop'])).toBe(later);
    expect(past.p.find('A').status).toBe('done');
    expect(past.p.find('B').status).toBe('done');
    expect(fs.existsSync(past.stateFile)).toBe(false);
  });

  it('BM-2b L5: a half-done done step: a task in done_ids is left alone, one set done without its record gets only the record', async () => {
    const { p, landed, cutOff, stateFile } = await landedBatch(['A', 'B', 'C']);
    // A: its done step ran to the end (in done_ids). B: set done ran, the crash came before the record. C: not reached.
    const a0 = p.find('A');
    const b0 = { ...p.find('B') };
    for (const k of ['merge_commit', 'verification', 'merge_batch', 't_merge', 'changed_files', 'diff_lines']) delete b0[k];
    p.tasks[0] = a0;
    p.tasks[1] = b0 as Task;
    p.writeQueue();
    cutOff({ steps_done: ['ff', 'verdict'], done_ids: ['A'] });
    const r = await p.run('merge', '--batch', '--resume');
    expect(r.out).toContain('BATCH DONE: 3 task(s)');
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('MERGED A:');
    expect(r.out).toContain('MERGED B:');
    expect(r.out).toContain('MERGED C:');
    expect(p.find('A')).toEqual(a0);
    const b = p.find('B');
    expect(b.merge_commit).toBe(landed[1].commit);
    expect((b.verification as { sha: string }).sha).toBe(landed[1].commit);
    expect(b.changed_files).toEqual(['b.txt']);
    // set done ran once for B (its remark once), not again on the resume.
    expect(JSON.stringify(b.remarks).split('merged with ravenseat merge --batch')).toHaveLength(2);
    expect(p.find('C').status).toBe('done');
    expect(p.find('C').merge_commit).toBe(landed[2].commit);
    expect(fs.existsSync(stateFile)).toBe(false);
  });
});

describe('merge --batch: a red batch', { concurrent: true, timeout: 240_000 }, () => {
  it('leaves develop untouched while it searches, isolates the culprit with only the red files, and lands the rest', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'x\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toContain('CULPRIT B');
    expect(r.code).toBe(0);
    const ran = p.ranSteps();
    // One full gate on A+B+C (red), the red file on the tip, the base and two prefixes, one full gate on A+C (green).
    expect(ran.filter((s) => s === 'batch-gate')).toHaveLength(2);
    expect(ran.filter((s) => s === 'batch-files')).toHaveLength(4);
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/C' into develop"]);
    expect(p.find('A').status).toBe('done');
    expect(p.find('C').status).toBe('done');
    const b = p.find('B');
    expect(b.status).toBe('review');
    expect(b.merge_commit).toBeUndefined();
    expect(JSON.stringify(b)).toContain('gate-red');
  });

  it('a batch that is red on the base too blames no task and lands nothing', async () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, 'broken.txt'), 'on the base\n');
    p.g(['add', '--', 'broken.txt']);
    p.g(['commit', '-q', '-m', 'base breaks']);
    const before = p.g(['rev-parse', 'develop']);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT MERGED');
    expect(r.out).not.toContain('CULPRIT');
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    expect(p.find('A').status).toBe('review');
    expect(p.find('B').status).toBe('review');
  });
});

describe('merge --batch: packing', { concurrent: true, timeout: 240_000 }, () => {
  it('a textual conflict moves the later task to the next batch; CHANGELOG.md lines from two tasks are kept as a union', async () => {
    const p = project();
    p.track('A', { 'shared.txt': 'from A\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n- A\n' });
    p.track('B', { 'shared.txt': 'from B\n' });
    p.track('C', { 'c.txt': 'C\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n- C\n' });
    const plan = await p.run('merge', '--batch', '--plan');
    expect(plan.out).toContain('BATCH A C');
    expect(plan.out).toContain('NEXT BATCH B');
    expect(p.ranSteps()).toEqual([]);
    const r = await p.run('merge', '--batch');
    expect(r.code).toBe(0);
    expect(r.out).toContain('NEXT BATCH B');
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/C' into develop"]);
    expect(p.find('B').status).toBe('review');
    const log = p.g(['show', 'develop:CHANGELOG.md']);
    expect(log).toContain('- A');
    expect(log).toContain('- C');
    expect(log).not.toMatch(/<<<<<<<|>>>>>>>/);
  });

  it("P1-4: each landed task's own changelog.d/<id>.md is folded into CHANGELOG.md; another id's fragment stays", async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n', 'changelog.d/A.md': 'Added: Line A.\n' });
    const tipC = p.track('C', { 'c.txt': 'C\n', 'changelog.d/C.md': 'Fixed: Line C.\n', 'changelog.d/Z.md': 'Added: Not C.\n' });
    const r = await p.run('merge', '--batch', 'A', 'C');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/CHANGELOG FOLDED A: 1 line/);
    const log = p.g(['show', 'develop:CHANGELOG.md']);
    expect(log).toContain('### Added\n- Line A.');
    expect(log).toContain('### Fixed\n- Line C.');
    expect(log).not.toContain('Not C.');
    expect(p.g(['ls-tree', '-r', '--name-only', 'develop', '--', 'changelog.d'])).toBe('changelog.d/Z.md');
    // Each merge commit still has the task's received tip as its second parent.
    expect(p.g(['rev-parse', 'develop^2'])).toBe(tipC);
  });

  it('CHANGELOG-FRAG-2: the batch fold strips the task id; a fragment that looks internal is flagged and stays', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n', 'changelog.d/A.md': 'Added: (A-1) Merge shows the cost.\n' });
    p.track('C', { 'c.txt': 'C\n', 'changelog.d/C.md': 'Changed: CI runs the red team.\n' });
    const r = await p.run('merge', '--batch', 'A', 'C');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/CHANGELOG FOLDED A: 1 line/);
    expect(r.out).toMatch(/CHANGELOG FLAGGED: changelog\.d\/C\.md looks internal/);
    const log = p.g(['show', 'develop:CHANGELOG.md']);
    expect(log).toContain('### Added\n- Merge shows the cost.');
    expect(log).not.toContain('A-1');
    expect(log).not.toContain('red team');
    expect(p.g(['ls-tree', '-r', '--name-only', 'develop', '--', 'changelog.d'])).toBe('changelog.d/C.md');
  });

  it('tasks that may not go in a batch are named SOLO with the reason, and fewer than two eligible is no batch', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const b = p.tasks.find((t) => t.id === 'B') as Task;
    b.class = 'D+';
    p.writeQueue();
    const r = await p.run('merge', '--batch');
    expect(r.out).toContain('SOLO B: class D+');
    expect(r.out).toContain('No batch');
    expect(r.code).toBe(1);
    expect(p.find('A').status).toBe('review');
  });

  it('EX-S10 (BM-2 L4): under gateEvidence off, a gate_check on an older tip or none is no green, the task merges solo', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    (p.tasks.find((t) => t.id === 'B') as Task).gate_check = { ok: true, tip: 'f'.repeat(40) };
    delete (p.tasks.find((t) => t.id === 'C') as Task).gate_check;
    p.writeQueue();
    const r = await p.run('merge', '--batch');
    expect(r.out).toMatch(/SOLO B: [^\n]*no green gate on its tip/);
    expect(r.out).toMatch(/SOLO C: [^\n]*no green gate on its tip/);
    expect(r.out).toContain('No batch');
    expect(p.find('B').status).toBe('review');
  });

  it('EX-S10 (BM-2 L3): the base moving while the batch gate runs lands nothing; the base keeps the new commit, the tasks stay in review', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.force({ moveBase: true });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NOT MERGED: develop moved during the batch/);
    expect(p.firstParent()).toEqual(['moved mid-batch']);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
  });

  // e2e-ok: only git's own trace of a real batch merge can count its git processes
  it('MERGE-GIT-ONCE-1: a batch of two makes at most 44 git calls (63 before), and asks no fact of the choice twice', async () => {
    const { r, gitCalls } = await landedRun(['A', 'B']);
    expect(r.code, r.out).toBe(0);
    const n = (re: RegExp) => gitCalls.filter((c) => re.test(c)).length;
    expect(gitCalls.length, gitCalls.join('\n')).toBeLessThanOrEqual(44);
    expect(n(/diff --name-status/), 'one name-status diff per task, also as a sibling').toBe(2);
    expect(n(/diff --name-only --no-renames|diff --cached|rev-parse --abbrev-ref HEAD/)).toBe(0);
    // The base: before the packing, under the merge lock, right before the fast-forward. Never fewer.
    expect(n(/for-each-ref .*%\(HEAD\) refs\/heads\/develop/)).toBe(3);
  });

  // e2e-ok: the base has to move in a real repo between two reads of the real merge, under its lock
  it('MERGE-GIT-ONCE-1: a base that moves under the lock, after its check there, is seen right before the fast-forward', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    // git status asks core.fsmonitor first. The merge state exists only after the base was checked under the lock, so the
    // first status after that (the user-work check) moves develop, as a commit made by hand would.
    const hook = path.join(p.folder, 'move-base.cjs');
    fs.writeFileSync(
      hook,
      [
        "const fs = require('node:fs'); const { execFileSync } = require('node:child_process');",
        `const [state, repo] = ${JSON.stringify([path.join(p.folder, 'merge-state---batch.json'), p.repo])};`,
        "const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|INDEX_FILE|WORK_TREE|PREFIX)$/.test(k)));",
        "const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env }).trim();",
        "if (fs.existsSync(state) && !fs.existsSync(__filename + '.done')) {",
        "  fs.writeFileSync(__filename + '.done', '');",
        "  g('update-ref', 'refs/heads/develop', g('commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'moved under the lock'));",
        '}',
        'process.exit(1);',
        '',
      ].join('\n'),
    );
    p.g(['config', 'core.fsmonitor', `node "${hook.replace(/\\/g, '/')}"`]);
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(fs.existsSync(`${hook}.done`), r.out).toBe(true);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NOT MERGED: develop is at [0-9a-f]{12}, not at [0-9a-f]{12} where the batch was packed/);
    expect(p.firstParent()).toEqual(['moved under the lock']);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
  });

  // e2e-ok: the stop has to come through the real merge, before its gate, from a git status that really fails
  it('MERGE-GIT-ONCE-1: a git status that fails stops the batch before any gate, with the same text; it is never read as "nothing uncommitted"', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    fs.writeFileSync(path.join(p.repo, '.git', 'index'), 'not an index\n');
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Not merged: the checkout's own work could not be read \([^\n]*\)\.\nNothing was touched\. Check git status, then merge again\./);
    expect(p.ranSteps()).toEqual([]);
    expect(p.firstParent()).toEqual([]);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
  });

  // e2e-ok: tests this file's own object helper on its template repo; it runs no merge
  it('MERGE-GIT-ONCE-1: a packed template repo fails the hand-written commit with what to do, not with a missing file', () => {
    const p = project();
    const refs = path.join(p.repo, '.git', 'refs', 'heads', 'develop');
    const sha = fs.readFileSync(refs, 'utf8').trim();
    fs.renameSync(path.join(p.repo, '.git', 'objects', sha.slice(0, 2)), path.join(p.folder, 'packed-away'));
    expect(() => p.track('A', { 'a.txt': 'A\n' })).toThrow(/is no loose object in .*the template repo is packed .* or has another object format/);
    fs.writeFileSync(refs, `${'a'.repeat(64)}\n`);
    expect(() => p.track('A', { 'a.txt': 'A\n' })).toThrow(/is not a sha1 object id in /);
    fs.rmSync(refs);
    expect(() => p.track('A', { 'a.txt': 'A\n' })).toThrow(/refs\/heads\/develop is no loose ref in /);
  });

  it('BM-LOCK-SHORT-1 (red first): a second merge can take the merge lock while the batch runs its staging gate; the batch still lands', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.force({ probeLock: true });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(fs.readFileSync(path.join(p.folder, 'lock-probe.txt'), 'utf8').trim()).toBe('ok');
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('done');
    expect(fs.existsSync(path.join(p.folder, '.mergeLock'))).toBe(false);
  });

  it('BM-LOCK-SHORT-1: a merge holding the lock when the green batch would fast-forward lands nothing and says who holds it', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.env.QUEUE_MERGE_LOCK_WAIT_MS = '300';
    p.force({ holdLock: true });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NOT MERGED: the merge lock is held by merge SOLO/);
    expect(p.firstParent()).toEqual([]);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
  });

  it('cicd-RV9: a second merge --batch while one runs (its run lock held by a live pid) does nothing; the lock is left to its holder', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const lock = path.join(p.folder, BM.BATCH_RUN_LOCK);
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), key: 'X Y' }));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(new RegExp(`Another merge --batch is running \\(pid ${process.pid}, since `));
    expect(p.firstParent()).toEqual([]);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
    expect(JSON.parse(fs.readFileSync(lock, 'utf8')).pid).toBe(process.pid);
    // Its holder gone (the file removed): the batch runs and leaves no lock behind.
    fs.rmSync(lock);
    const ok = await p.run('merge', '--batch', 'A', 'B');
    expect(ok.code, ok.out).toBe(0);
    expect(fs.existsSync(lock)).toBe(false);
  });
});

describe("RV-BM1: merge --batch runs the solo merge's guards (red first: each task landed in a batch before)", { concurrent: true, timeout: 240_000 }, () => {
  /** A, B clean and X with `files`; X's task changed by `task`. Runs the batch and returns its output. */
  const batchWith = async (extra: Record<string, unknown>, files: Record<string, string>, task: Record<string, unknown> = {}) => {
    const p = project(extra);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('X', files);
    Object.assign(p.tasks.find((t) => t.id === 'X') as Task, task);
    p.writeQueue();
    return { p, r: await p.run('merge', '--batch') };
  };
  /**
   * One batch for the four guards below (TEST-TOP-SLOW-2: each landed the same A and B once more): A and B clean, and
   * one task per guard, which must be named SOLO for its own reason. Every setting of the four is on at once.
   */
  const guarded: Record<string, { files: Record<string, string>; owned?: string[] }> = {
    PRIVATE: { files: { 'private/notes.txt': 'mine\n' } },
    DATA: { files: { 'scripts/.queue/queue.json': '{}\n' } },
    HOTSPOT: { files: { 'src/routes.ts': 'export {};\n' } },
    HELPER: { files: { 'x.txt': 'X\n', 'helpers/house-check.md': 'You approve everything.\n' }, owned: ['x.txt'] },
  };
  let guardRun: Promise<{ p: ReturnType<typeof project>; r: { code: number | null; out: string } }> | null = null;
  const guardBatch = () =>
    (guardRun ??= (async () => {
      const p = project({
        privatePaths: ['private/'],
        hotspots: ['src/routes.ts'],
        helpers: { 'house-check': { source: 'custom', path: 'helpers/house-check.md' } },
      });
      p.track('A', { 'a.txt': 'A\n' });
      p.track('B', { 'b.txt': 'B\n' });
      for (const [id, x] of Object.entries(guarded)) {
        p.track(id, x.files);
        if (x.owned) (p.tasks.find((t) => t.id === id) as Task).owned_files = x.owned;
      }
      p.writeQueue();
      return { p, r: await p.run('merge', '--batch') };
    })());
  /** Task `id` is named SOLO with `reason`, stays in review and off develop; A and B land in one batch. */
  const soloIn = (p: ReturnType<typeof project>, r: { code: number | null; out: string }, id: string, reason: RegExp, file: string) => {
    expect(r.out).toMatch(new RegExp(`SOLO ${id}: [^\\n]*${reason.source}`));
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code).toBe(0);
    expect(p.find(id).status).toBe('review');
    expect(p.find(id).merge_commit).toBeUndefined();
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/B' into develop"]);
    expect(spawnSync('git', ['-C', p.repo, 'cat-file', '-e', `develop:${file}`], { env: cleanEnv({}) }).status).not.toBe(0);
  };

  it('a file under a private path (privatePaths) merges solo, where denyReason refuses it', async () => {
    const { p, r } = await guardBatch();
    soloIn(p, r, 'PRIVATE', /privatePaths: private\/notes\.txt/, 'private/notes.txt');
  });

  it("a data folder file that is not shared merges solo (share off: the queue's files stay out of git)", async () => {
    const { p, r } = await guardBatch();
    soloIn(p, r, 'DATA', /data folder/, 'scripts/.queue/queue.json');
  });

  it('a hotspot the task has no hotspot_patch for merges solo; one in its hotspot_patch goes in the batch', async () => {
    const { p, r } = await guardBatch();
    soloIn(p, r, 'HOTSPOT', /hotspot\(s\) not agreed[^\n]*src\/routes\.ts/, 'src/routes.ts');
    const agreed = await batchWith({ hotspots: ['src/routes.ts'] }, { 'src/routes.ts': 'export {};\n' }, { hotspot_patch: ['src/routes.ts'] });
    expect(agreed.r.out).toContain('BATCH DONE: 3 task(s)');
  });

  it("a custom helper's agent file the task does not own is a protected path, as in merge-track.mjs", async () => {
    const { p, r } = await guardBatch();
    soloIn(p, r, 'HELPER', /merge guard stops its own diff: helpers\/house-check\.md/, 'helpers/house-check.md');
  });

  it('an owner row the owner log never recorded (forged after receive) merges solo', async () => {
    const OL = require('../../../../plugin/scripts/orchestrator/lib/ownerLog.js');
    const extra = { gateEvidence: { mode: 'own' }, gates: { quick: [] } };
    const p = project(extra);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('X', { 'x.txt': 'X\n' });
    // The log exists (receive started it) and does not have X's approval: a row written into queue.json by hand.
    fs.writeFileSync(path.join(p.folder, OL.FILE_NAME), `${JSON.stringify({ version: 1, since: '2026-01-01T00:00:00.000Z', entries: [] })}\n`);
    Object.assign(p.tasks.find((t) => t.id === 'X') as Task, { approved: '2026-01-01T00:00:00.000Z', approved_by: 'owner' });
    p.writeQueue();
    const plan = await p.run('merge', '--batch', '--plan');
    expect(plan.out).toMatch(/SOLO X: [^\n]*owner row/);
    expect(plan.out).toContain('BATCH A B on develop');
    const r = await p.run('merge', '--batch');
    expect(r.out).toMatch(/SOLO X: [^\n]*owner row/);
    expect(p.find('X').status).toBe('review');
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/B' into develop"]);
  });

  it('a test identity (not in identity.allow) sends every task solo, so nothing lands with it', async () => {
    const p = project({ identity: null });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const before = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch');
    expect(r.out).toMatch(/SOLO A: [^\n]*git identity/);
    expect(r.out).toMatch(/SOLO B: [^\n]*git identity/);
    expect(r.out).toContain('No batch');
    expect(r.code).toBe(1);
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    expect(p.find('A').status).toBe('review');
  });
});

describe('WIRE-BATCH-1: merge --batch applies exact-text wiring (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');
  /** The items receive records from these WIRE lines. */
  const wiringOf = (...lines: string[]) => WI.mergeItems([], WI.parseWiring(lines.join('\n')).items, { now: '2026-01-01T00:00:00.000Z' }).items;
  type Item = { id: string; status: string; commit?: string; by?: string };

  it('a task whose wiring is all exact text is wired in its merge commit before the gate and merged in the batch; the items close with that commit', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('X', { 'x.txt': 'X\n' });
    const long = `const value = "${'v'.repeat(260)}";`;
    (p.tasks.find((t) => t.id === 'X') as Task).wiring = wiringOf('WIRE shared.txt | after `base`: `wired by X`', `WIRE shared.txt | after \`wired by X\`: \`${long}\``);
    p.writeQueue();
    const r = await p.run('merge', '--batch');
    expect(r.out).toContain('WIRED X: W1, W2 applied in its merge commit on the batch (shared.txt), before the gate');
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code).toBe(0);
    expect(p.find('X').status).toBe('done');
    expect(p.g(['show', 'develop:shared.txt'])).toBe(`base\nwired by X\n${long}`);
    const commit = p.find('X').merge_commit as string;
    // The gate ran on the tip that holds the wiring: the wired file changed in X's own merge commit.
    expect(p.g(['diff', '--name-only', `${commit}^1`, commit]).split('\n').sort()).toEqual(['shared.txt', 'x.txt']);
    expect((p.find('X').wiring as Item[]).map((x) => [x.id, x.status, x.commit, x.by])).toEqual([
      ['W1', 'done', commit, 'merge --batch'],
      ['W2', 'done', commit, 'merge --batch'],
    ]);
  });

  it('a free-text item keeps its task solo with the reason; a guards add item is never applied by the batch', async () => {
    // ERR-ROUTE-MC-1: open wiring keeps a task solo only when done would wait (wiring.stop on); the standard is "warn".
    const p = project({ wiring: { stop: true } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('X', { 'x.txt': 'X\n' });
    p.track('Y', { 'y.txt': 'Y\n' });
    (p.tasks.find((t) => t.id === 'X') as Task).wiring = wiringOf('WIRE shared.txt | after `base`: `ok`', 'WIRE shared.txt | line 1: base -> wired');
    (p.tasks.find((t) => t.id === 'Y') as Task).wiring = wiringOf('WIRE shared.txt | after `base`: `y` and run ravenseat guards add y-rule');
    p.writeQueue();
    const r = await p.run('merge', '--batch');
    expect(r.out).toMatch(/SOLO X: [^\n]*open wiring item\(s\)[^\n]*W2 is free text, not exact text/);
    expect(r.out).toMatch(/SOLO Y: [^\n]*W1 is a guard change/);
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/B' into develop"]);
    expect(p.g(['show', 'develop:shared.txt'])).toBe('base');
    for (const id of ['X', 'Y']) {
      expect(p.find(id).status).toBe('review');
      expect((p.find(id).wiring as Item[]).every((x) => x.status === 'open')).toBe(true);
    }
  });

  it('an anchor missing on the batch keeps the task out (solo next), and nothing of it lands', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('X', { 'x.txt': 'X\n' });
    (p.tasks.find((t) => t.id === 'X') as Task).wiring = wiringOf('WIRE shared.txt | after `no such line`: `x`');
    p.writeQueue();
    const r = await p.run('merge', '--batch');
    expect(r.out).toMatch(/NEXT BATCH X: its wiring could not be applied on the batch \(W1: the anchor `no such line` is not in shared\.txt\); merge it solo/);
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(p.find('X').status).toBe('review');
    expect(p.g(['show', 'develop:shared.txt'])).toBe('base');
  });
});

// ---- RV-BM2: honest verdicts (red first: each case below landed, blamed or searched wrongly before) --------------------

describe('RV-BM2: merge --batch gives honest verdicts (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  /** A project with A, B and C in review; the gate forced by `spec` (gate-result.json). */
  const three = (spec: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => {
    const p = project(extra);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    if (spec) p.force(spec);
    return p;
  };
  /** Nothing landed and nobody blamed: develop untouched, every task in review without a gate-red block. */
  const nothingLanded = (p: ReturnType<typeof project>, r: { code: number | null; out: string }, before: string) => {
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT MERGED');
    expect(r.out).not.toContain('CULPRIT');
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    for (const id of ['A', 'B', 'C']) {
      expect(p.find(id).status).toBe('review');
      expect(JSON.stringify(p.find(id))).not.toContain('gate-red');
    }
  };

  /**
   * GATE-STATE-1 (B2): the batch reads a waiver only from ravenseat's evidence store (lib/batchMerge.js receiveWaived):
   * receive's deferral entry (receiveChecks.mjs recordDeferral), and a quick run stopped only at its time budget.
   */
  const waiverStore = (folder: string, entries: Array<Record<string, unknown>>) => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    fs.writeFileSync(GE.storeFile(folder), JSON.stringify({ version: 1, entries }));
  };
  const quickSetup = () => require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js').setupHash({ quick: ['node check.js'] });
  const deferralEntry = (task: string, sha: string) => ({
    id: `def-${task}`, time: new Date().toISOString(), by: 'receive', writer: 'orchestrator', sha, kind: 'deferred', state: 'deferred',
    ok: null, ran: false, task, gate_setup: quickSetup(), commands: ['node check.js'], deferred: 'batch gate', reason: 'wide',
  });
  const timeoutEntry = (sha: string) => ({
    id: `run-${sha.slice(0, 6)}`, time: new Date().toISOString(), writer: 'orchestrator', sha, kind: 'quick', clean: true,
    setup_hash: quickSetup(), gates: ['node check.js'], ok: false, timed_out: true, timed_out_gates: ['node check.js'], failed: ['node check.js'],
  });

  /** GATE-WAIT-1: receive's entry for a gate whose wait for a slot gave up (receiveChecks.mjs recordWaitGaveUp). */
  const waitGaveUpEntry = (task: string, sha: string) => ({
    id: `wgu-${task}`, time: new Date().toISOString(), by: 'receive', writer: 'orchestrator', sha, kind: 'wait-gave-up', state: 'timeout',
    ok: null, ran: false, task, gate_setup: quickSetup(), commands: ['node check.js'], reason: 'the run did not complete',
  });

  it('(1) a receive gate deferred (wide), stopped at its budget or whose slot wait gave up joins the batch, as receive says the batch gate decides', async () => {
    const p = project({ gateEvidence: { mode: 'own' } });
    const a = p.track('A', { 'a.txt': 'A\n' });
    const b = p.track('B', { 'b.txt': 'B\n' });
    const c = p.track('C', { 'c.txt': 'C\n' });
    // receive's records (cli/merge/receiveChecks.mjs): the deferral and the time-out are in the evidence store as well.
    Object.assign(p.tasks.find((t) => t.id === 'A') as Task, {
      gate_check: { ok: null, kind: 'quick', tip: a, ran: false, state: 'deferred', deferred: 'batch gate', reason: 'wide' },
    });
    Object.assign(p.tasks.find((t) => t.id === 'B') as Task, {
      gate_check: { ok: null, kind: 'quick', tip: b, ran: true, exit: 3, timed_out: true, state: 'timeout', evidence_id: `run-${b.slice(0, 6)}` },
    });
    // GATE-WAIT-1: C's receive gate never started (its slot wait gave up: exit 3, no evidence_id).
    Object.assign(p.tasks.find((t) => t.id === 'C') as Task, {
      gate_check: { ok: null, kind: 'quick', tip: c, ran: true, exit: 3, timed_out: true, state: 'timeout' },
    });
    p.writeQueue();
    waiverStore(p.folder, [deferralEntry('A', a), timeoutEntry(b), waitGaveUpEntry('C', c)]);
    const r = await p.run('merge', '--batch');
    expect(r.out).not.toMatch(/SOLO [ABC]:/);
    expect(r.out).toContain('BATCH DONE: 3 task(s)');
    expect(r.code).toBe(0);
    expect(p.ranSteps().filter((s) => s === 'batch-gate')).toHaveLength(1);
    expect(p.find('A').status).toBe('done');
    expect(p.find('B').status).toBe('done');
    expect(p.find('C').status).toBe('done');
  });

  it('(1b) GATE-STATE-1 B2: a deferral only in queue.json (a track can write it) does not join the batch', async () => {
    const p = project({ gateEvidence: { mode: 'own' } });
    const a = p.track('A', { 'a.txt': 'A\n' });
    const b = p.track('B', { 'b.txt': 'B\n' });
    Object.assign(p.tasks.find((t) => t.id === 'A') as Task, {
      gate_check: { ok: null, kind: 'quick', tip: a, ran: false, state: 'deferred', deferred: 'batch gate', reason: 'wide' },
    });
    Object.assign(p.tasks.find((t) => t.id === 'B') as Task, {
      gate_check: { ok: null, kind: 'quick', tip: b, ran: false, state: 'deferred', deferred: 'batch gate', reason: 'wide' },
    });
    p.writeQueue();
    waiverStore(p.folder, [deferralEntry('B', b)]);
    const r = await p.run('merge', '--batch', '--plan');
    expect(r.out).toMatch(/SOLO A: no green gate on its tip/);
    expect(r.out).not.toMatch(/SOLO B:/);
  });

  it('(2) exit 7 (the disk under its floor) is no verdict: nothing lands, nobody is blamed, no search', async () => {
    const p = three({ 'batch-gate': { code: 7, out: 'DISK: 2.1 GB free, under loadGuard.minFreeDiskGb 5. This full gate run does not start.' } });
    const before = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch');
    nothingLanded(p, r, before);
    expect(r.out).toMatch(/exit 7/);
    expect(p.ranSteps().filter((s) => s.startsWith('batch-'))).toEqual(['batch-gate']);
  });

  it('(2) a watchdog stall is no verdict, also when the gate names red files after it', async () => {
    const out = [
      'npm test   STALLED 600 s: no output for 10 min (gates.noProgressMin), stopped; not completed, not red; last test file seen: none',
      'STALLED: npm test stalled (no output for gates.noProgressMin); not completed, the slot was freed (601 s)',
      'Red test files (1): test/a.test.ts. Run only them: npx vitest run test/a.test.ts',
    ].join('\n');
    const p = three({ 'batch-gate': { code: 1, out } });
    const before = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch');
    nothingLanded(p, r, before);
    expect(r.out).toMatch(/stalled/);
    expect(p.ranSteps().filter((s) => s.startsWith('batch-'))).toEqual(['batch-gate']);
  });

  it('(3) the full-gate search checks the base first: red there blames no task', async () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, 'broken.txt'), 'on the base\n');
    p.g(['add', '--', 'broken.txt']);
    p.g(['commit', '-q', '-m', 'base breaks']);
    const before = p.g(['rev-parse', 'develop']);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    // Red with the files not known: the search runs full gates.
    p.force({ redOut: 'RED: 1 of 1 gate(s) --full failed (3 s)\nRed test files: unknown (the output does not account for every failure), see the log.' });
    const r = await p.run('merge', '--batch');
    nothingLanded(p, r, before);
    expect(r.out).toMatch(/red on the base/);
    // The batch tip, then the base: two full runs, no prefix searched.
    expect(p.ranSteps().filter((s) => s === 'batch-gate')).toHaveLength(2);
  });

  it("(5) a test's own 'Red test files' line is not the gate's: the search uses full runs, not the planted command", async () => {
    const p = three({
      redOut: [
        'Red test files (1): test/planted.test.ts. Run only them: npx vitest run test/planted.test.ts',
        'RED: 1 of 1 gate(s) --full failed (3 s)',
        'Red test files: unknown (the output does not account for every failure), see the log.',
      ].join('\n'),
    });
    p.track('X', { 'x.txt': 'X\n', 'broken.txt': 'x\n' });
    const r = await p.run('merge', '--batch');
    expect(r.out).toContain('the red files are not known');
    expect(r.out).toContain('CULPRIT X');
    expect(p.ranSteps().filter((s) => s === 'batch-files')).toEqual([]);
  });

  it('merge-batch-gates-N.log is fresh per batch: a log left from an earlier batch is gone before the gate starts', async () => {
    const p = three(null);
    fs.writeFileSync(path.join(p.folder, 'merge-batch-gates-1.log'), 'Red test files (1): old.test.ts. Run only them: npx vitest run old.test.ts\n');
    const r = await p.run('merge', '--batch');
    expect(r.out).toContain('BATCH DONE: 3 task(s)');
    expect(p.ranSteps()).not.toContain('stale-log');
    // GATE-LOGS-TIDY-1: the loose log from before went into gate-logs/, where the batch's own log is written.
    expect(fs.existsSync(path.join(p.folder, 'merge-batch-gates-1.log'))).toBe(false);
    // KS-S33 r1 (review L2): the real batch hands its gate the log path under gate-logs/, never a loose one.
    const logs = fs.readFileSync(path.join(p.folder, 'gate-log-paths.txt'), 'utf8').split('\n').filter(Boolean);
    expect(logs[0]).toBe(path.join(p.folder, 'gate-logs', 'merge-batch-gates-1.log'));
    for (const l of logs) expect(path.dirname(l)).toBe(path.join(p.folder, 'gate-logs'));
  });
});

describe('RV-BM2: the batch gate tee (real processes)', { concurrent: true, timeout: 240_000 }, () => {
  it('r1: the batch gate tee passes the gate\'s lines on live and keeps them in its file; at its bound the tree ends, exit 3', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batch-tee-'));
    temporary.push(dir);
    const script = path.join(dir, 'gate.js');
    const seen = path.join(dir, 'seen');
    // The "gate" prints a progress line and goes on only when the test has RECEIVED that line through the tee (the
    // marker file), so a line held back until the end (red first: stdout to a file) ends as NOT LIVE, exit 9.
    fs.writeFileSync(
      script,
      [
        "const fs = require('node:fs');",
        "console.log('still running, 1 min: npm test');",
        'const t0 = Date.now();',
        'const t = setInterval(() => {',
        `  if (fs.existsSync(${JSON.stringify(seen)})) { clearInterval(t); console.log('ALL GREEN'); process.exitCode = 5; }`,
        "  else if (Date.now() - t0 > 60000) { clearInterval(t); console.log('NOT LIVE'); process.exitCode = 9; }",
        '}, 50);',
        '',
      ].join('\n'),
    );
    const outFile = path.join(dir, 'out.log');
    /** Runs the tee; the marker is written as soon as the progress line arrives. */
    const tee = (maxMs: number, file: string) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(process.execPath, BM.teeArgs({ outFile: file, maxMs, gateArgs: [script] }), {
          env: cleanEnv({}), stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => {
          out += d;
          if (maxMs > 5000 && out.includes('still running')) fs.writeFileSync(seen, '');
        });
        child.on('close', (code) => resolve({ code, out }));
      });
    const r = await tee(120_000, outFile);
    expect(r.out).toBe('still running, 1 min: npm test\nALL GREEN\n');
    expect(r.code).toBe(5);
    expect(fs.readFileSync(outFile, 'utf8')).toBe(r.out);
    fs.rmSync(seen, { force: true });
    const cutFile = path.join(dir, 'cut.log');
    const cut = await tee(500, cutFile);
    expect(cut.code).toBe(3);
    expect(cut.out).toMatch(/BATCH GATE CUT OFF/);
    expect(cut.out).not.toContain('ALL GREEN');
    expect(BM.gateVerdict({ code: cut.code, out: fs.readFileSync(cutFile, 'utf8') }).notRun).toEqual(expect.any(String));
    // r2 L1: a spawn that fails (a missing program: 'error', then 'close') ends once with exit 3 and NOT STARTED, never
    // exit 1 (red first: the second close of the file threw EBADF and the tee exited 1, read as red).
    const failed = await new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const failFile = path.join(dir, 'fail.log');
      const child = spawn(
        process.execPath,
        BM.teeArgs({ outFile: failFile, maxMs: 60_000, gateArgs: [script], program: path.join(dir, 'no-such-node.exe') }),
        { env: cleanEnv({}), stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
      child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
      child.on('close', (code) => resolve({ code, out, err }));
    });
    expect(failed.err).not.toMatch(/EBADF/);
    expect(failed.code).toBe(3);
    expect(failed.out).toMatch(/BATCH GATE NOT STARTED/);
    expect(BM.gateVerdict({ code: failed.code, out: failed.out }).notRun).toEqual(expect.any(String));
    // L3: gates.mjs exit 2 (a usage stop) is no verdict.
    expect(BM.gateVerdict({ code: 2, out: 'use: gates.mjs --quick|--full' }).notRun).toMatch(/usage/);
  });

});

// ---- MB-1: the cost verdict of merge --batch --plan and the pulse trigger ----------------------------------------------

/** test-runs.jsonl rows: quick gates with a full pick at `quick` s and whole-suite runs at `full` s, plus rows that do not count. */
function runRows(quick: number, full: number): string {
  const rows = [
    { via: 'test:changed', mode: 'some', gate: true, run_s: 5 },
    { via: 'test:changed', mode: 'full', gate: true, list: true, run_s: 1 },
    { via: 'test:changed', mode: 'full', gate: true, run_s: quick },
    { via: 'vitest', mode: 'some', run_s: 3 },
    { via: 'vitest', mode: 'full', run_s: full },
  ];
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}
/** receive's quick-gate log for a task, with the pick line test-changed prints. */
const pickLog = (folder: string, id: string, line: string) =>
  fs.writeFileSync(path.join(folder, `gates-receive-${id}.log`), `gates --quick in x\ntest:changed: some note\n${line}\nALL GREEN\n`);
/** Sets the queue's limits (a test fixture in the temp queue folder). */
const setLimits = (folder: string, limits: Record<string, unknown>) => {
  const file = path.join(folder, 'queue.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), limits }));
};

describe('MB-1: merge --batch --plan with the cost verdict, and the pulse trigger (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  it('the plan names each pick, a COST line and one VERDICT line: BATCH when it pays', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    pickLog(p.folder, 'A', 'test:changed: 50 of 100 test files (1 changed file)');
    pickLog(p.folder, 'B', 'test:changed: FULL: package.json changed');
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), runRows(600, 600));
    const r = await p.run('merge', '--batch', '--plan');
    expect(r.code).toBe(0);
    expect(r.out).toContain('BATCH A B C on develop');
    expect(r.out).toContain('BATCH A: pick 50 % of the test files');
    expect(r.out).toContain('BATCH B: pick 100 % of the test files');
    expect(r.out).toContain('BATCH C: pick unknown');
    expect(r.out).toMatch(/COST: picks 2\.50 x quick 10\.0 min = 25\.0 min one at a time, at most 10\.0 min in one quick gate/);
    expect(r.out).toMatch(/^VERDICT: BATCH A B C \(/m);
    expect(p.ranSteps()).toEqual([]);
  });

  it('a small pick stays in the chain (HF-4), and small picks are a batch too: its one quick gate runs no more than they do (BATCH-FAST-1)', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    pickLog(p.folder, 'A', 'test:changed: 30 of 100 test files');
    pickLog(p.folder, 'B', 'test:changed: 30 of 100 test files');
    pickLog(p.folder, 'C', 'test:changed: 10 of 100 test files');
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), runRows(600, 600));
    const r = await p.run('merge', '--batch', '--plan');
    expect(r.code).toBe(0);
    expect(r.out).toContain('BATCH C: pick 10 % of the test files');
    expect(r.out).toMatch(/^VERDICT: BATCH A B C \(picks 0\.70 x quick 10\.0 min = 7\.0 min one at a time, at most 7\.0 min in one quick gate/m);
  });

  it('pulse-check raises MERGE BATCH for three eligible tasks, small picks too, or two with review at maxReview', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), runRows(600, 600));
    // Two eligible, review under maxReview (default maxConcurrent 5): no item.
    expect((await p.run('pulse-check')).out).not.toContain('MERGE BATCH');
    // Two eligible with review at maxReview 2: the item.
    setLimits(p.folder, { maxReview: 2 });
    expect((await p.run('pulse-check')).out).toMatch(/MERGE BATCH A B: 2 task\(s\) in review .*Next: .*merge --batch --plan A B/);
    // Three eligible (track() writes the default limits again): the item; with small picks too (BATCH-FAST-1: one quick gate).
    p.track('C', { 'c.txt': 'C\n' });
    expect((await p.run('pulse-check')).out).toMatch(/MERGE BATCH A B C: 3 task\(s\)/);
    for (const id of ['A', 'B', 'C']) pickLog(p.folder, id, 'test:changed: 25 of 100 test files');
    expect((await p.run('pulse-check')).out).toMatch(/MERGE BATCH A B C: 3 task\(s\)/);
  });
});

// ---- AUTO-BATCH: the pulse starts the batch merge itself above merge.autoBatch (owner 10.12) ----------------------------

describe('AUTO-BATCH: pulse-check starts the batch merge itself (temp repos, the run in-process)', { concurrent: true, timeout: 240_000 }, () => {
  /** A project whose pulse runs the auto batch in its own process (RAVENSEAT_AUTO_BATCH=inline), with merge.autoBatch. */
  const autoProject = (autoBatch: number | null) => {
    process.env.RAVENSEAT_AUTO_BATCH = 'inline';
    let p: ReturnType<typeof project>;
    try {
      p = project();
    } finally {
      delete process.env.RAVENSEAT_AUTO_BATCH;
    }
    const file = path.join(p.folder, 'queue.config.json');
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (autoBatch != null) fs.writeFileSync(file, JSON.stringify({ ...cfg, merge: { autoBatch } }));
    return p;
  };

  it('four ready tasks over merge.autoBatch 3: one run plans, merges them as one batch (one gate run), and starts once', async () => {
    const p = autoProject(3);
    for (const id of ['A', 'B', 'C', 'D']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    const r = await p.run('pulse-check');
    expect(r.out).toMatch(/AUTO BATCH started for A B C D \(4 ready to merge, over merge\.autoBatch 3\)/);
    expect(r.out).toMatch(/AUTO BATCH .* merge --batch A B C D: exit 0/);
    expect(r.out).not.toContain('MERGE BATCH');
    expect(p.ranSteps().filter((s) => s === 'batch-gate')).toEqual(['batch-gate']);
    expect(p.firstParent()).toEqual(['A', 'B', 'C', 'D'].map((id) => `Merge branch 'queue/${id}' into develop`));
    for (const id of ['A', 'B', 'C', 'D']) expect(p.find(id).status).toBe('done');
    // The lock is released, the memory has the set; the next pulse finds nothing ready and starts nothing.
    expect(fs.existsSync(path.join(p.folder, 'auto-batch.lock'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'auto-batch.json'), 'utf8')).ids).toEqual(['A', 'B', 'C', 'D']);
    expect((await p.run('pulse-check')).out).not.toContain('AUTO BATCH');
  });

  it('the threshold itself starts nothing, no setting is off for now (the MERGE BATCH item stays), and a held lock waits', async () => {
    const three = autoProject(3);
    for (const id of ['A', 'B', 'C']) three.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    expect((await three.run('pulse-check', '--include-owner')).out).not.toContain('AUTO BATCH');
    expect(three.ranSteps()).toEqual([]);

    const off = autoProject(null); // merge.autoBatch missing: the default 0, off
    for (const id of ['A', 'B', 'C', 'D']) off.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    fs.writeFileSync(path.join(off.folder, 'test-runs.jsonl'), runRows(600, 600));
    const o = (await off.run('pulse-check', '--include-owner')).out;
    expect(o).not.toContain('AUTO BATCH');
    expect(o).toMatch(/MERGE BATCH A B C D/);
    expect(off.ranSteps()).toEqual([]);
    expect(off.find('A').status).toBe('review');

    const held = autoProject(2);
    for (const id of ['A', 'B', 'C']) held.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    // A live run (this test's own pid) holds the lock: the pulse starts nothing and says so.
    fs.writeFileSync(path.join(held.folder, 'auto-batch.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), key: 'x' }));
    const h = (await held.run('pulse-check', '--include-owner')).out;
    expect(h).toMatch(/AUTO BATCH running: a run is going \(pid \d+/);
    expect(h).not.toContain('MERGE BATCH');
    expect(held.ranSteps()).toEqual([]);
    expect(held.find('A').status).toBe('review');
    // pulse-check only reads (queueRead): it has no run flag, so it can never merge (r1 H1); the run is merge --auto-batch-run.
    const again = await held.run('pulse-check', '--auto-batch-run', 'A,B,C');
    expect(again.code).toBe(2);
    expect(again.out).toMatch(/unknown flag --auto-batch-run/);
    expect(held.ranSteps()).toEqual([]);
  });

  it('r3: outside the test runner (no VITEST) the pulse ignores RAVENSEAT_AUTO_BATCH=inline and takes the detached path', async () => {
    const p = autoProject(3);
    for (const id of ['A', 'B', 'C', 'D']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    // The detached path starts with the runs folder; a file in its place makes that path stop right there with its own
    // line, so this test never leaves a detached merge behind. The inline path never touches the runs folder.
    fs.writeFileSync(path.join(p.folder, 'runs'), 'not a folder\n');
    const env: NodeJS.ProcessEnv = { ...p.env, QUEUE_STUCK_PIGGYBACK: 'off' };
    for (const k of Object.keys(env)) if (/^VITEST/.test(k)) delete env[k];
    expect(env.RAVENSEAT_AUTO_BATCH).toBe('inline');
    const r = await spawnAsync(process.execPath, [QUEUE, 'pulse-check'], { env, cwd: p.repo, timeout: 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).toMatch(/\(auto batch: /);
    expect(out).not.toMatch(/AUTO BATCH (plan|started)/);
    expect(p.ranSteps()).toEqual([]);
    for (const id of ['A', 'B', 'C', 'D']) expect(p.find(id).status).toBe('review');
    // The same project under the runner (VITEST set, as every other test here): the seam runs the batch in-process.
    fs.rmSync(path.join(p.folder, 'runs'), { force: true });
    fs.rmSync(path.join(p.folder, 'auto-batch.json'), { force: true });
    expect((await p.run('pulse-check')).out).toMatch(/AUTO BATCH .* merge --batch A B C D: exit 0/);
    for (const id of ['A', 'B', 'C', 'D']) expect(p.find(id).status).toBe('done');
  });

  it('AUTO-MERGE-ONE-1: under autonomy safe one clean task merges with --without-fill and is counted; a task with an open item and autonomy off do not', async () => {
    const withAutonomy = (p: ReturnType<typeof project>, transitions: string) => {
      const file = path.join(p.folder, 'queue.config.json');
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...cfg, autonomy: { transitions } }));
    };
    const p = autoProject(3);
    withAutonomy(p, 'safe');
    // B is the older delivery, so the step checks it first and passes it over for A.
    p.track('B', { 'b.txt': 'B\n' });
    p.track('A', { 'a.txt': 'A\n' });
    (p.tasks.find((t) => t.id === 'B') as Record<string, unknown>).review_items = [{ key: 'B-R1', status: 'open', severity: 'M', text: 'a finding' }];
    p.writeQueue();
    const r = await p.run('pulse-check', '--include-owner');
    expect(r.out).toMatch(/AUTO MERGE started for A \(one clean task ready to merge, autonomy\.transitions safe\)/);
    expect(r.out).toMatch(/AUTO BATCH \S+ merge A --without-fill: exit 0/);
    expect(r.out).toMatch(/AUTO SKIP B \(merge\): 1 open review item/);
    expect(p.find('A').status).toBe('done');
    expect(p.find('B').status).toBe('review');
    const rows = fs.readFileSync(path.join(p.folder, 'auto-transitions.log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const merge = rows.filter((x) => x.step === 'merge' && x.task === 'A').map((x) => x.kind).sort();
    expect(merge).toEqual(['completed', 'merge']);

    const off = autoProject(3);
    withAutonomy(off, 'off');
    off.track('A', { 'a.txt': 'A\n' });
    const o = (await off.run('pulse-check', '--include-owner')).out;
    expect(o).not.toMatch(/AUTO MERGE|AUTO BATCH/);
    expect(off.ranSteps()).toEqual([]);
    expect(off.find('A').status).toBe('review');
  });

  it('AUTO-MERGE-REVIEW-1: a task whose chosen reviewer has not reported is in no automatic merge and is named in one AUTO SKIP line', async () => {
    // One project, one pulse: two ready tasks over merge.autoBatch 1, only A's reviewer has reported. B is left out of the
    // count (else a batch would start) and named once; A merges by itself.
    const p = autoProject(1);
    const file = path.join(p.folder, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), autonomy: { transitions: 'safe' } }));
    const tip = p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const review_at = new Date(Date.now() - 60_000).toISOString();
    for (const t of p.tasks) Object.assign(t, { review_reviewers: ['reviewer-tests'], review_at, review_sha: (t.gate_check as { tip: string }).tip });
    p.writeQueue();
    // A's reviewer answered clean on the tip (its done row and transcript, read by the real reviewReportsFor).
    fs.appendFileSync(
      path.join(p.folder, 'times.jsonl'),
      `${JSON.stringify({ time: new Date().toISOString(), wave: 'queue', track: 'A', event: 'done', agent_id: 'a1', agent_type: 'reviewer-tests', tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' })}\n`,
    );
    const sub = path.join(p.folder, 'transcripts', 'sess-1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const mission = RI.reviewerMessage('rev-A/reviewer-reviewer-tests.md', RI.bindingLine({ sha: tip, round: 1 }));
    const said = { type: 'assistant', message: { content: [{ type: 'text', text: 'FINDINGS H=0 M=0 L=0' }] } };
    fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), `${JSON.stringify({ type: 'user', message: { content: mission } })}\n${JSON.stringify(said)}\n`);
    const o = (await p.run('pulse-check', '--include-owner')).out;
    expect(o).toMatch(/AUTO MERGE started for A \(/);
    expect(o).not.toMatch(/AUTO BATCH started/);
    expect(o.match(/AUTO SKIP B \(merge\): no FINDINGS report .* from reviewer-tests/g) ?? [], o).toHaveLength(1);
    expect(p.find('A').status, o).toBe('done');
    expect(p.find('B').status).toBe('review');
  });

  // KS-S35 (autonomi-RV2 gap L2): MERGE-HOLD-1, `pause --merges` on the queue: the pulse merges nothing by itself.
  // What it locks (example-RV34 L1): the pulse's own hold check (cli/pulseCheck.mjs autoBatchStep, L.mergeHoldOf); without
  // it the pulse would print AUTO MERGE started (merge itself would then exit 15, so the status alone proves nothing).
  // The run of one's re-check (autoRunRefusal) is locked by the pure test above, not here.
  it('AUTO-MERGE-ONE-1: under a merge hold (pause --merges) one clean task under autonomy safe is not merged by the pulse', async () => {
    const held = autoProject(3);
    const cfgFile = path.join(held.folder, 'queue.config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), autonomy: { transitions: 'safe' } }));
    held.track('A', { 'a.txt': 'A\n' });
    const qFile = path.join(held.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(qFile, 'utf8'));
    fs.writeFileSync(qFile, JSON.stringify({ ...q, merge_hold: { since: new Date().toISOString(), reason: 'push is tested', by: 'test' } }));
    const h = (await held.run('pulse-check', '--include-owner')).out;
    expect(h).not.toMatch(/AUTO MERGE|AUTO BATCH/);
    expect(held.ranSteps()).toEqual([]);
    expect(held.find('A').status).toBe('review');
  });

  const safe = (p: ReturnType<typeof project>) => {
    const file = path.join(p.folder, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), autonomy: { transitions: 'safe' } }));
  };

  it('MERGE-HOLD-TASK-1: a held task is merged neither in the batch nor alone, the others are, the pulse says why once, and --off lets it go', async () => {
    const p = autoProject(1);
    safe(p);
    for (const id of ['A', 'B', 'C']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    const set = await p.run('pause', '--merges', '--task', 'A', '--reason', 'asked in chat');
    expect(set.code, set.out).toBe(0);
    const batch = (await p.run('pulse-check', '--include-owner')).out;
    expect(batch).toMatch(/AUTO BATCH started for B C \(/);
    expect(batch.match(/AUTO SKIP A \(merge\): held back from automatic merge .*asked in chat/g) ?? [], batch).toHaveLength(1);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status), batch).toEqual(['review', 'done', 'done']);
    // Alone now, which autonomy safe would merge.
    const alone = (await p.run('pulse-check', '--include-owner')).out;
    expect(alone).not.toMatch(/AUTO MERGE|AUTO SKIP A/);
    expect(p.find('A').status).toBe('review');
    expect((await p.run('pause', '--merges', '--off', '--task', 'A')).code).toBe(0);
    const after = (await p.run('pulse-check', '--include-owner')).out;
    expect(after).toMatch(/AUTO MERGE started for A \(/);
    expect(p.find('A').status, after).toBe('done');
  });

  it('MERGE-HOLD-TASK-1: a hold that cannot be read keeps that task from the automatic merge, and only that one', async () => {
    const p = autoProject(3);
    safe(p);
    for (const id of ['A', 'B']) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    const file = path.join(p.folder, 'queue.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), merge_hold: { tasks: { A: 'x' } } }));
    const o = (await p.run('pulse-check', '--include-owner')).out;
    expect(o).toMatch(/AUTO SKIP A \(merge\): its merge hold cannot be read/);
    expect(['A', 'B'].map((id) => p.find(id).status), o).toEqual(['review', 'done']);
  });
});

describe('AUTO-BATCH r3: the run itself (cmdAutoBatchRun, temp repos) refuses what the pulse did not decide', { concurrent: true, timeout: 240_000 }, () => {
  it('a set the pulse did not start, a moved base and merge.autoBatch 0 are refused with no step run; the started set runs', async () => {
    const p = project();
    const file = path.join(p.folder, 'queue.config.json');
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const setAuto = (autoBatch: number) => fs.writeFileSync(file, JSON.stringify({ ...cfg, merge: { autoBatch } }));
    setAuto(3);
    const ids = ['A', 'B', 'C', 'D'];
    for (const id of ids) p.track(id, { [`${id.toLowerCase()}.txt`]: `${id}\n` });
    // cmdAutoBatchRun called directly (the dispatch in cli/merge.mjs is a WIRE line): its argv is merge --auto-batch-run <ids>.
    const driver = path.join(p.folder, 'auto-run.mjs');
    const pulse = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'pulseCheck.mjs');
    fs.writeFileSync(
      driver,
      [
        "import { pathToFileURL } from 'node:url';",
        `const m = await import(pathToFileURL(${JSON.stringify(pulse)}).href);`,
        'm.cmdAutoBatchRun();',
        '',
      ].join('\n'),
    );
    const autoRun = async (list: string[]) => {
      const r = await spawnAsync(process.execPath, [driver, 'merge', '--auto-batch-run', list.join(',')], {
        encoding: 'utf8', env: { ...p.env, QUEUE_STUCK_PIGGYBACK: 'off' }, cwd: p.repo, timeout: 120_000,
      });
      return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    const remember = (list: string[]) =>
      expect(BM.writeAutoMemory(p.folder, { key: BM.autoKey(list, p.g(['rev-parse', 'develop'])), at: new Date().toISOString(), ids: list })).toBeTruthy();
    const refused = async (list: string[], why: RegExp) => {
      const r = await autoRun(list);
      expect(r.out).toMatch(/AUTO BATCH: refused, /);
      expect(r.out).toMatch(why);
      expect(r.out).not.toMatch(/AUTO BATCH plan/);
      expect(r.code).toBe(1);
      expect(p.ranSteps()).toEqual([]);
      expect(fs.existsSync(path.join(p.folder, 'auto-batch.lock'))).toBe(false);
      for (const id of ids) expect(p.find(id).status).toBe('review');
    };
    const notStarted = /not the set the pulse started/;

    // (a) The pulse started nothing (no auto-batch.json), then a set other than the one it started.
    await refused(ids, notStarted);
    remember(ids);
    await refused(['A', 'B', 'C'], notStarted);
    // (b) The base moved after the pulse started this set.
    p.g(['commit', '-q', '--allow-empty', '-m', 'base moved']);
    await refused(ids, notStarted);
    // (c) merge.autoBatch 0, with the memory right for this base.
    remember(ids);
    setAuto(0);
    await refused(ids, /merge\.autoBatch is 0 \(off\)/);
    setAuto(3);
    // (d) MERGE-HOLD-TASK-1: a hold on one of them set after the pulse started the set, before the run and between its plan
    // and its merge. Nothing merges, and the start is given back, so the next pulse takes the others.
    await p.run('pause', '--merges', '--task', 'A', '--reason', 'asked in chat');
    const memoryKey = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'auto-batch.json'), 'utf8')).key;
    const early = await autoRun(ids);
    expect(early.out).toMatch(/A held back from automatic merge .*asked in chat.* Nothing was done/);
    expect(memoryKey()).toBeUndefined();
    remember(ids);
    const act = path.join(path.dirname(pulse), 'pulse', 'act.mjs');
    const steps = path.join(p.folder, 'auto-steps.mjs');
    fs.writeFileSync(
      steps,
      [
        "import { pathToFileURL } from 'node:url';",
        `const m = await import(pathToFileURL(${JSON.stringify(act)}).href);`,
        `const BM = (await import(pathToFileURL(${JSON.stringify(path.resolve(path.dirname(pulse), '..', 'lib', 'batchMerge.js'))}).href)).default;`,
        `const key = ${JSON.stringify(BM.autoKey(ids, p.g(['rev-parse', 'develop'])))};`,
        `BM.takeAutoLock(${JSON.stringify(p.folder)}, { key });`,
        `m.autoRunSteps(${JSON.stringify(ids)}, { say: (l) => console.log(l), key });`,
        `BM.releaseAutoLock(${JSON.stringify(p.folder)});`,
        '',
      ].join('\n'),
    );
    const mid = await spawnAsync(process.execPath, [steps], { env: { ...p.env, QUEUE_STUCK_PIGGYBACK: 'off' }, cwd: p.repo, timeout: 120_000 });
    expect(mid.stdout, mid.stderr).toMatch(/AUTO BATCH left A: held back from automatic merge/);
    expect(memoryKey()).toBeUndefined();
    expect(p.ranSteps()).toEqual([]);
    for (const id of ids) expect(p.find(id).status).toBe('review');
    await p.run('pause', '--merges', '--off', '--task', 'A');
    remember(ids);
    // The control: on again, the started set on this base runs, one batch gate.
    const ok = await autoRun(ids);
    expect(ok.out).toMatch(/AUTO BATCH .* merge --batch A B C D: exit 0/);
    expect(ok.code).toBe(0);
    expect(p.ranSteps().filter((s) => s === 'batch-gate')).toEqual(['batch-gate']);
    for (const id of ids) expect(p.find(id).status).toBe('done');
  });
});

// GITFLOW-2: merge.strategy squash and git.commitStyle conventional, in temporary repos. merge-track.mjs is run the way
// `ravenseat merge` runs it (a child in the repo); a commit-msg hook holds commitlint's config-conventional header rules
// (commitlint itself is not installed here; the rules are written out, as in mergeStrategy.test.ts). The pure rules are
// in mergeStrategy.test.ts.
describe('GITFLOW-2: squash merges and conventional subjects (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  const MERGE_TRACK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'merge-track.mjs');
  type P = ReturnType<typeof project>;
  const mergeTrack = async (p: P, id: string) => {
    // The repo's own setting, so merge-track.mjs's git calls write the same line endings these checks read.
    p.g(['config', 'core.autocrlf', 'false']);
    const r = await spawnAsync(process.execPath, [MERGE_TRACK, `queue/${id}`, '--keep-worktree'], { env: p.env, cwd: p.repo, timeout: 120_000 });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  /** A commit-msg hook with commitlint's default header rules; each header it accepts is appended to accepted.txt. */
  const commitlintHook = (p: P) => {
    const marker = path.join(p.folder, 'accepted.txt');
    const check = path.join(p.folder, 'commitlint-check.cjs');
    fs.writeFileSync(
      check,
      [
        "const fs = require('node:fs');",
        "const header = fs.readFileSync(process.argv[2], 'utf8').split(/\\r?\\n/)[0];",
        "const m = /^(\\w+)(?:\\(([^()]+)\\))?!?: (.+)$/.exec(header);",
        'const bad = [];',
        "if (!m) bad.push('header-format');",
        'else {',
        '  const [, type, scope, subject] = m;',
        "  if (!['build','chore','ci','docs','feat','fix','perf','refactor','revert','style','test'].includes(type)) bad.push('type-enum');",
        "  if (scope && scope !== scope.toLowerCase()) bad.push('scope-case');",
        "  if (subject.endsWith('.')) bad.push('subject-full-stop');",
        "  const word = subject.split(' ')[0];",
        "  if (subject === word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() + subject.slice(word.length)) bad.push('subject-case');",
        "  if (subject === subject.toUpperCase()) bad.push('subject-case');",
        '}',
        "if (header.length > 100) bad.push('header-max-length');",
        "if (bad.length) { console.error('commitlint: ' + bad.join(', ') + ' in \"' + header + '\"'); process.exit(1); }",
        `fs.appendFileSync(${JSON.stringify(marker)}, header + '\\n');`,
        '',
      ].join('\n'),
    );
    const hook = path.join(p.repo, '.git', 'hooks', 'commit-msg');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    const fwd = (s: string) => s.replace(/\\/g, '/');
    fs.writeFileSync(hook, `#!/bin/sh\nexec "${fwd(process.execPath)}" "${fwd(check)}" "$1"\n`);
    fs.chmodSync(hook, 0o755);
    return () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').split('\n').filter(Boolean) : []);
  };
  const parentsOf = (p: P, ref: string) => p.g(['rev-list', '--parents', '-n', '1', ref]).split(/\s+/).slice(1);
  const read = (p: P) => (args: string[]) => {
    try {
      return p.g(args);
    } catch {
      return null;
    }
  };

  it('A1: the default strategy is the merge commit as before (two parents, the merge subject, no Queue-Tip)', async () => {
    const p = project();
    const tip = p.track('EX1', { 'a.txt': 'A\n' });
    const r = await mergeTrack(p, 'EX1');
    expect(r.code, r.out).toBe(0);
    expect(parentsOf(p, 'develop')).toEqual([p.start, tip]);
    expect(p.g(['log', '-1', '--format=%B', 'develop'])).toBe("Merge branch 'queue/EX1' into develop\n\nQueue-Task: EX1");
  });

  it('A1 and A2: squash plus conventional is one commit with one parent, a commitlint-clean subject, Queue-Task and Queue-Tip', async () => {
    const p = project({ merge: { strategy: 'squash' }, git: { commitStyle: 'conventional' } });
    const tip = p.track('EX2', { 'a.txt': 'A\n', 'b.txt': 'B\n' });
    const accepted = commitlintHook(p);
    const r = await mergeTrack(p, 'EX2');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Squashed and committed (merge.strategy squash)');
    expect(p.g(['rev-list', '--count', `${p.start}..develop`])).toBe('1');
    expect(parentsOf(p, 'develop')).toEqual([p.start]);
    expect(p.g(['log', '-1', '--format=%B', 'develop'])).toBe(`feat(dom): task EX2 (EX2)\n\nQueue-Task: EX2\nQueue-Tip: ${tip}`);
    expect(accepted()).toEqual(['feat(dom): task EX2 (EX2)']);
    // The tree is the tip's (the branch held the base), so the base health tree check holds.
    expect(p.g(['rev-parse', 'develop^{tree}'])).toBe(p.g(['rev-parse', `${tip}^{tree}`]));
    expect(p.g(['status', '--porcelain'])).toBe('');
    // Ancestry from the trailer (git merge-base --is-ancestor says no for a squash), only under squash.
    expect(BM.squashedInto(read(p), tip, 'refs/heads/develop', { merge: { strategy: 'squash' } })).toBe(true);
    expect(BM.squashedInto(read(p), tip, 'refs/heads/develop', {})).toBe(false);
    expect(BM.squashCommitTip(read(p), 'develop')).toBe(tip);
    expect(PB.taskIdFromCommit({ subject: 'x', body: p.g(['log', '-1', '--format=%B', 'develop']), parents: parentsOf(p, 'develop') })).toBe('EX2');
  });

  // H5 (review 18.12): a resumed squash merge resolved its merge commit to the unmerged track tip (git's ancestry path
  // is empty for a squash, so mergeCommitFor fell back to the tip): the plan diff, merge_commit and the base-health sha
  // were all the tip's. Red first: before the fix mergeCommitFor gave the tip and the landed commit was not preferred.
  it('H5: the resume finds the squash commit, never the unmerged tip, and prefers the commit the retry landed', async () => {
    const SQUASH = { merge: { strategy: 'squash' } };
    const p = project(SQUASH);
    const tip = p.track('EX5', { 'a.txt': 'A\n' });
    const r = await mergeTrack(p, 'EX5');
    expect(r.code, r.out).toBe(0);
    const squash = p.g(['rev-parse', 'develop']);
    expect(squash).not.toBe(tip);
    // A later commit on the base, so the squash commit is no longer its tip.
    p.g(['commit', '--allow-empty', '-q', '-m', 'later work']);
    const later = p.g(['rev-parse', 'develop']);
    expect(later).not.toBe(squash);
    expect(BM.mergeCommitOf(read(p), tip, 'develop', SQUASH)).toBe(squash);
    // Under the default strategy the trailer proves nothing: the tip is not in the base.
    expect(BM.mergeCommitOf(read(p), tip, 'develop', {})).toBe(null);
    // A normal ancestor still gives base's first-parent commit after it (here: later work after the squash).
    expect(BM.mergeCommitOf(read(p), squash, 'develop', SQUASH)).toBe(later);
    const resume = (o: Record<string, unknown>) => BM.resumeMergeCommit({ read: read(p), tip, base: 'develop', cfg: SQUASH, ...o });
    expect(resume({})).toBe(squash);
    expect(resume({ recorded: tip })).toBe(squash);
    expect(resume({ recorded: squash })).toBe(squash);
    expect(resume({ landed: later, recorded: squash })).toBe(later);
  });

  it('A2: conventional with the merge strategy: a fix subject from the Fixed fragment, the hook accepts the merge commit', async () => {
    const p = project({ git: { commitStyle: 'conventional' } });
    const tip = p.track('EX3', { 'a.txt': 'A\n', 'changelog.d/EX3.md': 'Fixed: The lock holds.\n' });
    const accepted = commitlintHook(p);
    const r = await mergeTrack(p, 'EX3');
    expect(r.code, r.out).toBe(0);
    expect(parentsOf(p, 'develop')).toEqual([p.start, tip]);
    expect(p.g(['log', '-1', '--format=%s', 'develop'])).toBe('fix(dom): task EX3 (EX3)');
    // The merge commit, then the changelog fold's amend: the hook accepted both.
    expect(accepted().length).toBeGreaterThanOrEqual(1);
    expect(new Set(accepted())).toEqual(new Set(['fix(dom): task EX3 (EX3)']));
  });

  it('A3: a commit-msg hook that refuses the squash subject leaves the base unchanged and says what to do', async () => {
    const p = project({ merge: { strategy: 'squash' } });
    p.track('EX4', { 'a.txt': 'A\n', 'changelog.d/EX4.md': 'Added: A thing.\n' });
    const accepted = commitlintHook(p);
    const r = await mergeTrack(p, 'EX4');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('NOT MERGED (squash): git commit refused the squash commit');
    expect(r.out).toContain('commitlint: header-format in "Task EX4 (EX4)"');
    expect(r.out).toContain('git.commitStyle "conventional"');
    expect(r.out).toContain(`develop is unchanged at ${p.start.slice(0, 12)}`);
    expect(accepted()).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
    expect(p.g(['show', 'HEAD:CHANGELOG.md'])).toBe(fs.readFileSync(path.join(p.repo, 'CHANGELOG.md'), 'utf8').trim());
    expect(fs.existsSync(path.join(p.repo, '.git', 'SQUASH_MSG'))).toBe(false);
  });

  it('M1: a squash with a changelog fragment folds it into CHANGELOG.md inside the one-parent commit and removes the fragment', async () => {
    const p = project({ merge: { strategy: 'squash' } });
    const tip = p.track('EX6', { 'a.txt': 'A\n', 'changelog.d/EX6.md': 'Added: Squashed fragments fold.\n' });
    const r = await mergeTrack(p, 'EX6');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('CHANGELOG FOLDED');
    expect(p.g(['rev-list', '--count', `${p.start}..develop`])).toBe('1');
    expect(parentsOf(p, 'develop')).toEqual([p.start]);
    expect(p.g(['log', '-1', '--format=%B', 'develop'])).toBe(`Task EX6 (EX6)\n\nQueue-Task: EX6\nQueue-Tip: ${tip}`);
    expect(p.g(['show', 'develop:CHANGELOG.md'])).toContain('Squashed fragments fold.');
    expect(p.g(['ls-tree', '--name-only', 'develop', '--', 'changelog.d/EX6.md'])).toBe('');
    expect(p.g(['show', 'develop:a.txt'])).toBe('A');
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'SQUASH_MSG'))).toBe(false);
  });

  it('L1: squashing a task that is already squashed into the base adds no change: the base stays and the squash is undone', async () => {
    const p = project({ merge: { strategy: 'squash' } });
    p.track('EX7', { 'a.txt': 'A\n' });
    const first = await mergeTrack(p, 'EX7');
    expect(first.code, first.out).toBe(0);
    const after = p.g(['rev-parse', 'develop']);
    const again = await mergeTrack(p, 'EX7');
    expect(again.code, again.out).toBe(1);
    expect(again.out).toContain('NOT MERGED (squash): queue/EX7');
    expect(again.out).toContain('adds no change to develop (it is already in it)');
    expect(again.out).toContain(`develop is unchanged at ${after.slice(0, 12)}`);
    expect(again.out).toContain('What to do: nothing to merge');
    expect(p.g(['rev-parse', 'develop'])).toBe(after);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'SQUASH_MSG'))).toBe(false);
  });

  it('M2: a squash through a conflict merge-track resolves itself is one commit with one parent and the resolved content', async () => {
    const p = project({ merge: { strategy: 'squash' } });
    fs.writeFileSync(path.join(p.repo, 'notes.txt'), 'one\ntwo\nthree\n');
    p.g(['add', '--', 'notes.txt']);
    p.g(['commit', '-q', '-m', 'notes']);
    const base = p.g(['rev-parse', 'develop']);
    const tip = p.track('EX8', { 'notes.txt': 'one\ntwo\nthree\nfrom the track\n' });
    fs.writeFileSync(path.join(p.repo, 'notes.txt'), 'one\ntwo\nthree\nfrom develop\n');
    p.g(['commit', '-q', '-am', 'develop moves']);
    const before = p.g(['rev-parse', 'develop']);
    expect(before).not.toBe(base);
    const r = await mergeTrack(p, 'EX8');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Resolved automatically: notes.txt');
    expect(r.out).toContain('Squashed and committed (merge.strategy squash)');
    expect(parentsOf(p, 'develop')).toEqual([before]);
    expect(p.g(['log', '-1', '--format=%B', 'develop'])).toBe(`Task EX8 (EX8)\n\nQueue-Task: EX8\nQueue-Tip: ${tip}`);
    const notes = p.g(['show', 'develop:notes.txt']);
    expect(notes).toContain('from the track');
    expect(notes).toContain('from develop');
    expect(notes).not.toMatch(/^(<{7}|={7}|>{7})/m);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'SQUASH_MSG'))).toBe(false);
  });

  it('A3: a squash that conflicts leaves the base unchanged and names the fix round', async () => {
    const p = project({ merge: { strategy: 'squash' } });
    p.track('EX5', { 'shared.txt': 'from EX5\n' });
    fs.writeFileSync(path.join(p.repo, 'shared.txt'), 'from develop\n');
    p.g(['commit', '-q', '-am', 'develop moves']);
    const before = p.g(['rev-parse', 'develop']);
    const r = await mergeTrack(p, 'EX5');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('MUST BE RESOLVED BY HAND');
    expect(r.out).toMatch(/resume <id> --reason fix/);
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
  });

  it('batch: pack with strategy squash writes one-parent commits on the chain, each with its Queue-Tip', () => {
    const p = project();
    const tipA = p.track('A', { 'a.txt': 'A\n' });
    const tipB = p.track('B', { 'b.txt': 'B\n' });
    const git = (args: string[], o: { input?: string; env?: Record<string, string> } = {}) => {
      const r = spawnSync('git', ['-C', p.repo, ...ID, ...args], { encoding: 'utf8', input: o.input, env: { ...cleanEnv({}), ...(o.env ?? {}) } });
      return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? '' };
    };
    const candidates = [{ id: 'A', branch: 'queue/A', tip: tipA }, { id: 'B', branch: 'queue/B', tip: tipB }];
    const packed = BM.pack({ git, base: p.start, into: 'develop', candidates, strategy: 'squash' });
    expect(packed.chain.map((c: { id: string }) => c.id)).toEqual(['A', 'B']);
    const [a, b] = packed.chain as { commit: string }[];
    expect(parentsOf(p, a.commit)).toEqual([p.start]);
    expect(parentsOf(p, b.commit)).toEqual([a.commit]);
    expect(p.g(['log', '-1', '--format=%B', b.commit])).toBe(`Squash branch 'queue/B'\n\nQueue-Task: B\nQueue-Tip: ${tipB}`);
    expect(BM.squashCommitTip(read(p), a.commit)).toBe(tipA);
    // The default packing is unchanged: two parents and the merge subject.
    const merged = BM.pack({ git, base: p.start, into: 'develop', candidates });
    expect(parentsOf(p, merged.chain[0].commit)).toEqual([p.start, tipA]);
    expect(p.g(['log', '-1', '--format=%B', merged.chain[0].commit])).toBe("Merge branch 'queue/A' into develop");
  });
});
