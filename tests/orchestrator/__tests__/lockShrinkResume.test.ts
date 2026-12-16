// =============================================================
// lockShrinkResume.test.ts: LOCK-SHRINK-1 end to end, against temporary git repos (never the main repo or the real queue).
//
// (1) The default branch diff reader (lib/logic/conflicts.js gitDiffReader) on a real repo: a review task owning 3
//     files whose branch changed 2 holds those 2; after the branch is merged into main it holds none; the heads are read
//     from the ref files (also packed-refs), and `git diff` runs once per (base head, branch head) pair.
//     CLAIM-SSOT-1: with its branch deleted after the merge (merge_commit in main) it holds none, else its whole list.
// (2) `ravenseat resume <id>` of a shrunk review task refuses with exit 1 when another active task owns one of its full
//     owned_files (it claims the full list again with a conflict check).
// REMINDER: the change that wires the claim check into cli/run.mjs cmdResume (the LOCK-SHRINK-1 WIRE line) sets
// RESUME_OPEN to null here in the same commit; that turns the assert in (2) on. While the gap is open the case says so
// on the console and returns, so it never fails.
// =============================================================
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

const RESUME_OPEN: string | null = null;

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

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

/** The parent's env without GIT_* (the fixture's git must not read the parent's repo or index). */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  return env;
}

/** A temporary repo on `base` with a.txt, b.txt, c.txt, and branch queue/R that changed `changed`. */
function repoWith(base: string, changed: string[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lockshrink-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() }).trim();
  g('init', '-q', '-b', base);
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, f), `${f}\n`);
  g('add', '--', 'a.txt', 'b.txt', 'c.txt');
  g('commit', '-q', '-m', 'start');
  g('switch', '-q', '-c', 'queue/R');
  for (const f of changed) fs.writeFileSync(path.join(repo, f), `${f} from R\n`);
  g('add', '--', ...changed);
  g('commit', '-q', '-m', 'feat: R');
  g('switch', '-q', base);
  return { folder, repo, g };
}

const reviewTask = (owned: string[]) => ({
  id: 'R',
  title: 'Task R',
  domain: 'd-R',
  class: 'K',
  status: 'review',
  mission: 'The mission for R.',
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: owned,
  project: 'app',
  started: '2026-01-01T00:00:00.000Z',
  delivered: '2026-01-01T02:00:00.000Z',
  branch: 'queue/R',
  attempts: [{ id: 'a1', state: 'ended', reserved: '2026-01-01T00:00:00.000Z', outcome: 'delivered' }],
});

describe('the default branch diff reader on a real repo (LOCK-SHRINK-1)', () => {
  const savedGit = process.env.QUEUE_GIT;
  const savedOff = process.env.RAVENSEAT_CLAIM_SHRINK;
  const savedFolder = process.env.QUEUE_FOLDER;
  // CLAIM-SSOT-1: the claim readers' disk cache (claim-cache.json) goes in the queue data folder: a temporary one here.
  beforeEach(() => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-claimcache-'));
    temporary.push(data);
    process.env.QUEUE_FOLDER = data;
  });
  afterEach(() => {
    if (savedGit === undefined) delete process.env.QUEUE_GIT;
    else process.env.QUEUE_GIT = savedGit;
    if (savedFolder === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = savedFolder;
    if (savedOff === undefined) delete process.env.RAVENSEAT_CLAIM_SHRINK;
    else process.env.RAVENSEAT_CLAIM_SHRINK = savedOff;
    C.setClaimDiffReader(null);
  });

  it('holds the 2 changed files of 3, one git diff per head pair, and none after the branch is merged', () => {
    // The base branch is the config's (this repo: main), so the temporary repo uses it too.
    const { repo, g } = repoWith('main', ['a.txt', 'b.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    C.setClaimDiffReader(null);
    const r = reviewTask(['a.txt', 'b.txt', 'c.txt']);
    const t0 = Date.now();
    expect([...C.claimOf(r, t0)].sort()).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(1);
    // A poll later: the refs are read again, the pair is the same, so no new git diff.
    for (let i = 1; i <= 5; i++) C.claimOf(r, t0 + i * 3000);
    const w = { ...reviewTask(['c.txt']), id: 'W', status: 'waiting', branch: 'queue/W', attempts: [] };
    expect(C.conflictPart(w, r)).toBeNull();
    expect(C.claimDiffRuns()).toBe(1);
    // Merged: the merge base is the branch tip, so nothing is left and the task holds no file.
    g('merge', '-q', '--no-ff', '--no-edit', 'queue/R');
    expect(C.claimOf(r, t0 + 30_000)).toEqual([]);
    expect(C.claimDiffRuns()).toBe(2);
    // Packed refs read the same (git gc packs them); the pair is unchanged, so still no new diff.
    g('pack-refs', '--all');
    expect(C.claimOf(r, t0 + 40_000)).toEqual([]);
    expect(C.claimDiffRuns()).toBe(2);
  });

  it('fails closed: a missing branch keeps the full claim and starts no git', () => {
    const { repo } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    C.setClaimDiffReader(null);
    const r = { ...reviewTask(['a.txt', 'b.txt']), branch: 'queue/NOT-THERE' };
    expect(C.claimOf(r, Date.now())).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(0);
  });

  // CLAIM-SSOT-1 (gitMergedReader): SETTINGS-CUT-B's branch was deleted after its merge and it held all 89 files again.
  it('a merged task whose branch is gone holds none; not merged, no merge_commit or an unknown commit: the full list', () => {
    const { repo, g } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    const owned = ['a.txt', 'b.txt'];
    const tip = g('rev-parse', 'queue/R');
    // Deleted before any merge: the commit is not in main, so the task holds its whole list.
    g('branch', '-q', '-D', 'queue/R');
    C.setClaimDiffReader(null);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: tip }, Date.now())).toEqual(owned);
    // Merged into main, the branch gone: it holds none.
    g('merge', '-q', '--no-ff', '--no-edit', tip);
    const mergeCommit = g('rev-parse', 'HEAD');
    C.setClaimDiffReader(null);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: mergeCommit }, Date.now())).toEqual([]);
    expect(C.effectiveClaims({ ...reviewTask(owned), merge_commit: mergeCommit })).toEqual([]);
    // No merge_commit: nothing says it was merged. A commit git does not know: a git error. Both fail closed.
    expect(C.claimOf(reviewTask(owned), Date.now())).toEqual(owned);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: 'f'.repeat(40) }, Date.now())).toEqual(owned);
  });

  // CLAIM-SSOT-1 review r2 M1: a rename claims both names (the diff runs with --no-renames).
  it('a branch that renames a.txt to d.txt holds both a.txt and d.txt', () => {
    const { repo, g } = repoWith('main', ['b.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    g('switch', '-q', 'queue/R');
    g('mv', 'a.txt', 'd.txt');
    g('commit', '-q', '-m', 'refactor: rename');
    g('switch', '-q', 'main');
    C.setClaimDiffReader(null);
    expect([...C.claimOf(reviewTask(['a.txt', 'b.txt', 'c.txt', 'd.txt']), Date.now())].sort()).toEqual(['a.txt', 'b.txt', 'd.txt']);
  });

  // CLAIM-SSOT-1 review L2: the write guard hook is a new process per Write or Edit; with the same heads it reads the
  // claim from the disk cache and starts no git. setClaimDiffReader(null) empties every in-memory cache (a new process).
  it('a new process with the same heads reads the claim from disk and starts no git (diff and merged-in-base)', () => {
    const { repo, g } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    const G = require('../../../plugin/scripts/orchestrator/lib/mergeGuard') as any;
    const r = reviewTask(['a.txt', 'b.txt']);
    const b = { ...reviewTask(['x.txt']), id: 'B', status: 'running', branch: 'queue/B', attempts: [] };
    const hook = () => {
      const t = performance.now();
      const out = G.foreignOwners(['b.txt', 'a.txt'], b, [r, b]);
      return { out, ms: performance.now() - t };
    };
    C.setClaimDiffReader(null);
    const first = hook();
    expect(first.out).toEqual([{ path: 'a.txt', owner: 'R' }]);
    expect(C.claimDiffRuns()).toBe(1);
    expect(fs.existsSync(path.join(process.env.QUEUE_FOLDER as string, 'claim-cache.json'))).toBe(true);
    C.setClaimDiffReader(null); // a new hook process
    const second = hook();
    expect(second.out).toEqual(first.out);
    expect(C.claimDiffRuns()).toBe(0);
    console.info(`CLAIM-SSOT-1 hook foreignOwners: ${first.ms.toFixed(1)} ms with git, ${second.ms.toFixed(1)} ms from the disk cache`);
    // Merged and gone: the merged-in-base answer is on disk too.
    const tip = g('rev-parse', 'queue/R');
    g('merge', '-q', '--no-ff', '--no-edit', tip);
    g('branch', '-q', '-D', 'queue/R');
    const merged = { ...r, merge_commit: g('rev-parse', 'HEAD') };
    C.setClaimDiffReader(null);
    expect(C.claimOf(merged, Date.now())).toEqual([]);
    expect(C.claimDiffRuns()).toBe(1);
    C.setClaimDiffReader(null);
    expect(C.claimOf(merged, Date.now())).toEqual([]);
    expect(C.claimDiffRuns()).toBe(0);
  });

  it('RAVENSEAT_CLAIM_SHRINK=off keeps the old rule (full claim)', () => {
    const { repo } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    process.env.RAVENSEAT_CLAIM_SHRINK = 'off';
    C.setClaimDiffReader(null);
    expect(C.claimOf(reviewTask(['a.txt', 'b.txt']), Date.now())).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(0);
  });
});

// CLAIM-SSOT-1 review L1: a ref read error (EBUSY, EPERM while git rewrites a ref on Windows) must never read as a
// branch that is gone; only "no loose ref and not in packed-refs" is gone. A fake git folder of plain files (no git
// process): refs/heads/main exists, queue/R has no ref; the merged reader says yes, so only the ref read decides.
describe('a ref read error is never "branch gone" (CLAIM-SSOT-1)', () => {
  const savedGit = process.env.QUEUE_GIT;
  const savedFolder = process.env.QUEUE_FOLDER;
  let root = '';
  const owned = ['a.txt', 'b.txt'];
  const merged = () => ({ ...reviewTask(owned), merge_commit: 'b'.repeat(40) });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-claimref-'));
    temporary.push(root);
    fs.mkdirSync(path.join(root, '.git', 'refs', 'heads', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'main'), `${'a'.repeat(40)}\n`);
    process.env.QUEUE_GIT = root;
    process.env.QUEUE_FOLDER = root;
    C.setClaimDiffReader(null);
    C.setMergedReader(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedGit === undefined) delete process.env.QUEUE_GIT;
    else process.env.QUEUE_GIT = savedGit;
    if (savedFolder === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = savedFolder;
    C.setClaimDiffReader(null);
    C.setMergedReader(null);
  });
  /** fs.readFileSync throws `code` for paths that end with `tail`. */
  const failRead = (tail: string, code: string) => {
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: any, ...rest: any[]) => {
      if (String(p).replace(/\\/g, '/').endsWith(tail)) throw Object.assign(new Error(code), { code });
      return (real as any)(p, ...rest);
    }) as any);
  };

  it('no loose ref and no packed-refs: gone, so a merged task holds []', () => {
    expect(C.claimOf(merged(), Date.now())).toEqual([]);
  });

  it.each(['EBUSY', 'EPERM', 'EACCES'])('%s on the branch ref keeps the full list', (code) => {
    failRead('refs/heads/queue/R', code);
    expect(C.claimOf(merged(), Date.now())).toEqual(owned);
  });

  // Review r2 L1: a loose ref that holds no sha (empty while git writes it, or a symbolic ref) is no missing ref.
  it.each([
    ['empty', ''],
    ['symbolic', 'ref: refs/heads/main\n'],
  ])('a loose branch ref that is %s keeps the full list', (_name, text) => {
    fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'queue', 'R'), text);
    expect(C.claimOf(merged(), Date.now())).toEqual(owned);
  });

  // Review r2 H1 (defence in depth): a disk entry is read only when it names the key's two shas and its time has
  // passed; an old-version key (`d`, read with renames) is never read. The fake repo has no objects, so a miss runs a
  // git diff that fails, and the task keeps its full list.
  it('the disk cache trusts only a current-version entry with matching shas and a past time', () => {
    const base = 'a'.repeat(40);
    const tip = 'c'.repeat(40);
    fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'queue', 'R'), `${tip}\n`);
    const r = reviewTask(owned);
    const write = (entries: Record<string, unknown>) => {
      fs.writeFileSync(path.join(root, 'claim-cache.json'), JSON.stringify({ entries }));
      C.setClaimDiffReader(null);
    };
    const past = Date.now() - 1000;
    write({ [`d2 ${base} ${tip}`]: { v: ['a.txt'], a: base, b: tip, at: past } });
    expect(C.claimOf(r, Date.now())).toEqual(['a.txt']);
    expect(C.claimDiffRuns()).toBe(0);
    for (const forged of [
      { [`d2 ${base} ${tip}`]: { v: [], a: base, b: tip, at: 9e15 } },
      { [`d2 ${base} ${tip}`]: { v: [], a: base, b: 'd'.repeat(40), at: past } },
      { [`d2 ${base} ${tip}`]: { v: [], at: past } },
      { [`d ${base} ${tip}`]: { v: [], at: past } },
    ]) {
      write(forged);
      expect(C.claimOf(r, Date.now())).toEqual(owned);
    }
  });

  it('EBUSY on packed-refs keeps the full list', () => {
    fs.writeFileSync(path.join(root, '.git', 'packed-refs'), '# pack-refs\n');
    failRead('packed-refs', 'EBUSY');
    expect(C.claimOf(merged(), Date.now())).toEqual(owned);
  });
});

describe('ravenseat resume claims the full list again with a conflict check (LOCK-SHRINK-1)', () => {
  it('resume of a shrunk review task refuses with exit 1 when another active task owns one of its full owned_files', () => {
    const { folder, repo } = repoWith('develop', ['a.txt']);
    const other = {
      ...reviewTask(['b.txt']),
      id: 'O',
      title: 'Task O',
      domain: 'd-O',
      status: 'running',
      branch: 'queue/O',
      attempts: [],
    };
    const noProject = ({ project: _p, ...t }: Record<string, any>) => t;
    const { file: queueFile } = seedQueue(folder, { tasks: [noProject(reviewTask(['a.txt', 'b.txt'])), noProject(other)] });
    const configFile = path.join(folder, 'queue.config.json');
    // The refusal is the hard lock on b.txt (LOCK-SOFT-2: soft is the code default).
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', locks: { mode: 'hard' } }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_LOAD: 'free=100,cpu=5',
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    delete env.RAVENSEAT_CLAIM_SHRINK;
    const before = fs.readFileSync(queueFile, 'utf8');
    const scratch = path.join(folder, 'scratch');
    const r = spawnSync(process.execPath, [QUEUE, 'resume', 'R', '--reason', 'fix', '--scratchpad', scratch], {
      encoding: 'utf8',
      env,
      cwd: folder,
      timeout: 60_000,
    });
    const refused = r.status === 1 && /R: cannot resume: file b\.txt is owned by O/.test(r.stderr ?? '');
    if (RESUME_OPEN) {
      // Open gap: say what happened; once it refuses, the WIRE line is in and RESUME_OPEN must be set to null.
      console.info(
        refused
          ? `${RESUME_OPEN}: resume refuses now; set RESUME_OPEN to null so this case guards cmdResume`
          : `${RESUME_OPEN} (exit ${r.status})`,
      );
      return;
    }
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(1);
    expect(r.stderr).toMatch(/R: cannot resume: file b\.txt is owned by O/);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);
  });

  // CLAIM-SSOT-1 review L3: two shrunk review tasks that both list c.txt (neither branch changes it). The first resume
  // claims its full list (a reserved attempt, under the queue lock); the second is then refused on c.txt, the text says
  // it was shrunk (not "an idle partial merge"), and the queue file is unchanged by the refusal.
  it('two resumes: the first claims c.txt, the second is refused on it and changes nothing', () => {
    const { folder, repo, g } = repoWith('develop', ['a.txt']);
    g('switch', '-q', '-c', 'queue/S');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b from S\n');
    g('add', '--', 'b.txt');
    g('commit', '-q', '-m', 'feat: S');
    g('switch', '-q', 'develop');
    const noProject = ({ project: _p, ...t }: Record<string, any>) => t;
    const s = { ...reviewTask(['b.txt', 'c.txt']), id: 'S', title: 'Task S', domain: 'd-S', branch: 'queue/S' };
    const { file: queueFile } = seedQueue(folder, { tasks: [noProject(reviewTask(['a.txt', 'c.txt'])), noProject(s)] });
    const configFile = path.join(folder, 'queue.config.json');
    // The refusal is the hard lock on c.txt (LOCK-SOFT-2: soft is the code default).
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', locks: { mode: 'hard' } }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_LOAD: 'free=100,cpu=5',
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    delete env.RAVENSEAT_CLAIM_SHRINK;
    const resume = (id: string) =>
      spawnSync(process.execPath, [QUEUE, 'resume', id, '--reason', 'context', '--scratchpad', path.join(folder, 'scratch')], {
        encoding: 'utf8',
        env,
        cwd: folder,
        timeout: 60_000,
      });
    const first = resume('R');
    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
    const before = fs.readFileSync(queueFile, 'utf8');
    const second = resume('S');
    expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(1);
    expect(second.stderr).toMatch(/S: cannot resume: file c\.txt is owned by R/);
    expect(second.stderr).toMatch(/held only its branch diff/);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);
  });

  // cicd-RV23 (CLAIM-SSOT-1 review gap L1/L2): the in-lock re-check (run.mjs claimRefusal inside edit) on its own. The
  // test holds the queue lock while both resumes start, so both pass the early check on the same queue and then wait at
  // the lock; after the release exactly one may claim c.txt, the other is refused under the lock (exit 1, nothing written).
  it('two concurrent resumes: both pass the early check, the in-lock check lets exactly one claim c.txt', async () => {
    const QL = require('../../../plugin/scripts/orchestrator/lib/queueLock.js') as any;
    const { folder, repo, g } = repoWith('develop', ['a.txt']);
    g('switch', '-q', '-c', 'queue/S');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b from S\n');
    g('add', '--', 'b.txt');
    g('commit', '-q', '-m', 'feat: S');
    g('switch', '-q', 'develop');
    const noProject = ({ project: _p, ...t }: Record<string, any>) => t;
    const s = { ...reviewTask(['b.txt', 'c.txt']), id: 'S', title: 'Task S', domain: 'd-S', branch: 'queue/S' };
    seedQueue(folder, { tasks: [noProject(reviewTask(['a.txt', 'c.txt'])), noProject(s)] });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', locks: { mode: 'hard' } }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_LOAD: 'free=100,cpu=5',
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    delete env.RAVENSEAT_CLAIM_SHRINK;
    delete env.QUEUE_LOCK_WAIT_MS;
    const lockDir = path.join(folder, '.lockState');
    const got = QL.acquire(lockDir, { waitMs: 5_000 });
    expect(got.ok).toBe(true);
    const resume = (id: string) =>
      new Promise<{ status: number | null; stderr: string }>((done) => {
        const p = spawn(process.execPath, [QUEUE, 'resume', id, '--reason', 'context', '--scratchpad', path.join(folder, 'scratch')], { env, cwd: folder });
        let stderr = '';
        p.stderr.on('data', (b) => (stderr += String(b)));
        p.on('close', (status) => done({ status, stderr }));
      });
    const both = [resume('R'), resume('S')];
    // Both read the queue (no attempt claimed yet) and pass the early check while the test holds the lock.
    await new Promise((r) => setTimeout(r, 4_000));
    QL.release(lockDir, got.me);
    const [r, sOut] = await Promise.all(both);
    expect([r.status, sOut.status].sort(), `${r.stderr}\n${sOut.stderr}`).toEqual([0, 1]);
    const loser = r.status === 1 ? { out: r, id: 'R', other: 'S' } : { out: sOut, id: 'S', other: 'R' };
    expect(loser.out.stderr).toMatch(new RegExp(`${loser.id}: cannot resume: file c\\.txt is owned by ${loser.other}`));
  }, 90_000);
});
