// =============================================================
// batchMerge.test.ts: `ravenseat merge --batch` (BM-2, lib/batchMerge.js, cli/merge.mjs cmdMergeBatch).
//
// Locks: (1) red first: three ordinary merges cost three gate runs; the same three tasks with --batch cost one, and the
// base's first-parent line has one "Merge branch 'queue/<id>'" commit per task, each task done with its own
// merge_commit; (2) pushBatch counts each task, push-check sees no external commit, and `ravenseat undo <id>` reverts
// only that task; (3) a red batch: main stays untouched while the culprit is searched with only the red files, the
// culprit gets an open gate-red block and stays in review, and the rest lands after one more gate; a red base blames no
// task and lands nothing; (4) a textual conflict moves the later task to the next batch and the batch goes on, while an
// append-only file (CHANGELOG.md) is merged as the union of both sides; (5) the pure rules: eligibility, the merge-tree
// and red-line parsers, the binary search and the culprit search.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and repo (QUEUE_GIT) with an injected runner
// (QUEUE_MERGE_RUNNING) for the gate and the file runs. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../batchMerge.js');
const PB = require('../pushBatch.js');
const G = require('../queueGit.js');

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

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

/** A temporary project on develop, gates set up (quick), base gate off, the injected runner logging every step. */
function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batch-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n');
  g(['add', '--', 'shared.txt', 'CHANGELOG.md']);
  g(['commit', '-q', '-m', 'start']);
  const start = g(['rev-parse', 'develop']);
  const tasks: Task[] = [];
  const writeQueue = () =>
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks }),
    );
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' } }),
  );
  const steps = path.join(folder, 'steps.log');
  const runner = path.join(folder, 'runner.mjs');
  // The gate is red on a commit whose tree has broken.txt; the red file is test/broken.test.ts.
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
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
      "    const broken = spawnSync('git', ['-C', repo, 'cat-file', '-e', tip + ':broken.txt']).status === 0;",
      "    if (!broken) return { code: 0, out: 'ALL GREEN' };",
      "    return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\nRed test files (1): test/broken.test.ts. Run only them: npx vitest run test/broken.test.ts\\n' };",
      '  }',
      "  const r = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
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
    QUEUE_MERGE_RUNNING: runner,
    QUEUE_LOAD: 'free=100,cpu=5',
    QUEUE_WAIT: 'off',
  });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: repo, timeout: 120_000 });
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
  const firstParent = () =>
    g(['log', '--first-parent', '--format=%s', `${start}..develop`]).split('\n').filter(Boolean).reverse();
  return { folder, repo, g, run, ranSteps, find, track, start, firstParent, tasks, writeQueue };
}

describe('merge --batch: one gate run for N merges (red first)', () => {
  it('three ordinary merges cost three gate runs; the same three with --batch cost one, with one merge commit per task', () => {
    const solo = project();
    solo.track('A', { 'a.txt': 'A\n' });
    solo.track('B', { 'b.txt': 'B\n' });
    solo.track('C', { 'c.txt': 'C\n' });
    for (const id of ['A', 'B', 'C']) expect(solo.run('merge', id, '--without-fill').code).toBe(0);
    expect(solo.ranSteps().filter((s) => s === 'gates')).toHaveLength(3);

    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = p.run('merge', '--batch', 'A', 'B', 'C', '--without-fill');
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

  it("each merge commit carries merge-track's message: the subject and the issue's Refs trailer", () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    (p.tasks.find((t) => t.id === 'A') as Task).issue = { repo: 'acme/tool', number: 12 };
    p.writeQueue();
    expect(p.run('merge', '--batch', '--without-fill').code).toBe(0);
    const a = p.find('A').merge_commit as string;
    expect(p.g(['log', '-1', '--format=%B', a])).toBe("Merge branch 'queue/A' into develop\n\nRefs: acme/tool#12");
    expect(p.g(['log', '-1', '--format=%B', p.find('B').merge_commit as string])).toBe("Merge branch 'queue/B' into develop");
  });

  it('a batch cut off after its gate is finished by merge --batch --resume, and a new batch waits for it', () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    expect(p.run('merge', '--batch', '--without-fill').code).toBe(0);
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
    const refused = p.run('merge', '--batch', '--without-fill');
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain('merge --batch --resume');
    const r = p.run('merge', '--batch', '--resume', '--without-fill');
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code).toBe(0);
    expect(p.g(['rev-parse', 'develop'])).toBe(tip);
    expect(p.find('A').status).toBe('done');
    expect(p.find('B').status).toBe('done');
    expect(p.find('B').merge_commit).toBe(landed[1].commit);
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
    expect(p.run('merge', '--batch', '--resume').out).toContain('No cut-off batch merge');
  });

  it('pushBatch counts each task, push-check sees no external commit, and undo <id> reverts a single task from the batch', () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    expect(p.run('merge', '--batch', '--without-fill').code).toBe(0);
    const git = G.makeGit(p.repo);
    const batch = PB.readBatch(git, { from: p.start, to: 'develop', prefix: 'queue/' });
    expect(batch.tasks).toEqual(['A', 'B', 'C']);
    const rows = G.classify(git, G.readFirstParents(git, { from: p.start, to: 'develop' }), { from: p.start });
    expect(rows.filter((x: { source: string }) => x.source === 'external')).toEqual([]);

    const u = p.run('undo', 'B', '--yes');
    expect(u.code).toBe(0);
    expect(fs.existsSync(path.join(p.repo, 'b.txt'))).toBe(false);
    expect(fs.existsSync(path.join(p.repo, 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(p.repo, 'c.txt'))).toBe(true);
    expect(p.find('B').status).toBe('waiting');
    expect(p.find('A').status).toBe('done');
  });
});

describe('merge --batch: a red batch', () => {
  it('leaves develop untouched while it searches, isolates the culprit with only the red files, and lands the rest', () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'x\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = p.run('merge', '--batch', 'A', 'B', 'C', '--without-fill');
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

  it('a batch that is red on the base too blames no task and lands nothing', () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, 'broken.txt'), 'on the base\n');
    p.g(['add', '--', 'broken.txt']);
    p.g(['commit', '-q', '-m', 'base breaks']);
    const before = p.g(['rev-parse', 'develop']);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT MERGED');
    expect(r.out).not.toContain('CULPRIT');
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    expect(p.find('A').status).toBe('review');
    expect(p.find('B').status).toBe('review');
  });
});

describe('merge --batch: packing', () => {
  it('a textual conflict moves the later task to the next batch; CHANGELOG.md lines from two tasks are kept as a union', () => {
    const p = project();
    p.track('A', { 'shared.txt': 'from A\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n- A\n' });
    p.track('B', { 'shared.txt': 'from B\n' });
    p.track('C', { 'c.txt': 'C\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n- C\n' });
    const plan = p.run('merge', '--batch', '--plan');
    expect(plan.out).toContain('BATCH A C');
    expect(plan.out).toContain('NEXT BATCH B');
    expect(p.ranSteps()).toEqual([]);
    const r = p.run('merge', '--batch', '--without-fill');
    expect(r.code).toBe(0);
    expect(r.out).toContain('NEXT BATCH B');
    expect(p.firstParent()).toEqual(["Merge branch 'queue/A' into develop", "Merge branch 'queue/C' into develop"]);
    expect(p.find('B').status).toBe('review');
    const log = p.g(['show', 'develop:CHANGELOG.md']);
    expect(log).toContain('- A');
    expect(log).toContain('- C');
    expect(log).not.toMatch(/<<<<<<<|>>>>>>>/);
  });

  it('tasks that may not go in a batch are named SOLO with the reason, and fewer than two eligible is no batch', () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const b = p.tasks.find((t) => t.id === 'B') as Task;
    b.class = 'D+';
    p.writeQueue();
    const r = p.run('merge', '--batch', '--without-fill');
    expect(r.out).toContain('SOLO B: class D+');
    expect(r.out).toContain('No batch');
    expect(r.code).toBe(1);
    expect(p.find('A').status).toBe('review');
  });
});

describe('lib/batchMerge.js: the pure rules', () => {
  it('eligibility names the first reason a task merges solo', () => {
    const o = { id: 'X', status: 'review', class: 'K' };
    const ok = { tip: 'a'.repeat(40), ahead: 1, gate: 'green', done: 'off' };
    expect(BM.eligibility(o, ok)).toEqual({ ok: true, reason: null });
    expect(BM.eligibility({ ...o, status: 'running' }, ok).reason).toMatch(/not review/);
    expect(BM.eligibility(o, { ...ok, gate: 'missing' }).reason).toMatch(/no green gate/);
    expect(BM.eligibility({ ...o, migr_block: '3600-3609' }, ok).reason).toMatch(/migration/);
    expect(BM.eligibility(o, { ...ok, mergeHooks: true }).reason).toMatch(/merge.hooks/);
    expect(BM.eligibility(o, { ...ok, guardStop: '.claude/settings.json' }).reason).toMatch(/merge guard/);
    expect(BM.eligibility(o, { ...ok, wiringOpen: 2 }).reason).toMatch(/wiring/);
  });

  it('parseMergeTree, parseRed and setupOf', () => {
    const oid = 'b'.repeat(40);
    const blob = 'c'.repeat(40);
    const out = `${oid}\u0000100644 ${blob} 1\tCHANGELOG.md\u0000100644 ${blob} 2\tCHANGELOG.md\u0000\u0000`;
    expect(BM.parseMergeTree(out)).toMatchObject({ tree: oid, files: ['CHANGELOG.md'] });
    expect(BM.parseMergeTree(`${oid}\u0000`).files).toEqual([]);
    const red = 'x\nRed test files (2): a.test.ts, b.test.ts. Run only them: npx vitest run a.test.ts b.test.ts\n';
    expect(BM.parseRed(red)).toEqual({ files: ['a.test.ts', 'b.test.ts'], complete: true, commands: ['npx vitest run a.test.ts b.test.ts'] });
    expect(BM.parseRed('ALL GREEN')).toEqual({ files: [], complete: false, commands: [] });
    expect(BM.setupOf({})).toMatchObject({ maxSize: 5, minSize: 2, unionFiles: ['CHANGELOG.md'] });
    expect(BM.setupOf({ mergeBatch: { maxSize: 99 } }).maxSize).toBe(5);
    expect(BM.isUnionFile('docs/CHANGELOG.md')).toBe(true);
    expect(BM.subjectFor('queue/A')).toBe("Merge branch 'queue/A'");
    expect(BM.subjectFor('queue/A', 'develop')).toBe("Merge branch 'queue/A' into develop");
  });

  it('findCulprit: a mapped task is checked on its prefix; otherwise a binary search over the prefixes', () => {
    const chain = ['T1', 'T2', 'T3', 'T4', 'T5'].map((id, i) => ({ id, commit: `c${i + 1}`, files: [`${id}.js`] }));
    const redFrom = (k: number) => (sha: string) => sha !== 'base' && Number(sha.slice(1)) >= k;
    const asked: string[] = [];
    const filesRed = (s: string) => {
      asked.push(s);
      return redFrom(4)(s);
    };
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x.test.ts'], filesRed }).id).toBe('T4');
    expect(asked[0]).toBe('c5'); // the batch tip first: the red must hold there before anything is blamed
    expect(asked.length).toBeLessThanOrEqual(5);
    const filesOf = (c: { files: string[] }) => c.files;
    const mapped = BM.findCulprit({ base: 'base', chain, failing: ['T2.js'], filesRed: redFrom(2), filesOf });
    expect(mapped.id).toBe('T2');
    expect(mapped.how).toMatch(/own diff/);
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => true }).id).toBeNull();
    const full = BM.findCulprit({ base: 'base', chain, gateRed: redFrom(3) });
    expect(full.id).toBe('T3');
    expect(full.fullRuns).toBeLessThanOrEqual(3);
  });

  it('findCulprit blames no task on a flake (green on the tip) or on a run without a verdict', () => {
    const chain = ['T1', 'T2', 'T3'].map((id, i) => ({ id, commit: `c${i + 1}` }));
    // The failing files are green on the tip when run alone: the gate's red was a flake, not T1 or T3.
    const flake = BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => false });
    expect(flake.id).toBeNull();
    expect(flake.how).toMatch(/flake/);
    expect(flake.runs).toBe(1);
    // A file run without a verdict (cut off) on the tip, or during the search: no blame, notRun.
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => null })).toMatchObject({ id: null, notRun: true });
    const midNull = (s: string) => (s === 'base' ? false : s === 'c3' ? true : null);
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: midNull })).toMatchObject({ id: null, notRun: true });
    // A full gate run that did not complete (gates.mjs exit 3 or 4) is null, never red: no blame on T1.
    expect(BM.findCulprit({ base: 'base', chain, gateRed: () => null })).toMatchObject({ id: null, notRun: true });
    expect(BM.firstRed(0, 4, () => null)).toEqual({ k: null, runs: 1, notRun: true });
  });

  it('runBatch: a culprit search cut off by a gate without a verdict lands nothing and blames nobody', () => {
    const calls: string[] = [];
    const candidates = ['T1', 'T2', 'T3'].map((id, i) => ({ id, branch: `queue/${id}`, tip: `t${i + 1}` }));
    // pack is real; a stub git gives every merge the same clean tree and a new commit id.
    let n = 0;
    const git = (args: string[]) => {
      if (args[0] === 'merge-tree') return { code: 0, out: `${'a'.repeat(40)}\u0000`, err: '' };
      if (args[0] === 'commit-tree') return { code: 0, out: `${String(++n).padStart(40, '0')}\n`, err: '' };
      return { code: 0, out: '', err: '' };
    };
    // The batch gate is red with unknown files; the full-gate search's first run does not complete.
    const gate = (sha: string) => {
      calls.push(sha);
      return calls.length === 1 ? { ok: false } : { ok: false, notRun: 'gates.mjs exit 3 (no verdict)' };
    };
    const r = BM.runBatch({ git, base: 'b'.repeat(40), candidates, gate });
    expect(calls).toHaveLength(2);
    expect(r.landed).toEqual([]);
    expect(r.culprits).toEqual([]);
    expect(r.stop).toMatch(/did not complete/);
    expect(r.waiting.map((w: { reason: string }) => w.reason)).toContain('the culprit search did not complete');
  });
});
