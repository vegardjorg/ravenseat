// =============================================================
// queueUndoMerge.test.ts: `ravenseat undo <id>` (GS-3, cli/undo.mjs, lib/undoMerge.js) against temporary git repos.
//
// Locks: (1) --dry shows the plan (the merge commit, the later tasks that share a file or depend on it) and changes
// nothing; (2) --yes reverts the merge with `git revert -m 1` as ONE new commit on top (history kept, nothing pushed),
// sets the task back to waiting with a note, and runs the base gate on the new tip as after a merge; (3) without
// merge_commit the merge log (the "Merge branch '<prefix><id>'" subject) finds it; (4) the refusals, each with nothing
// changed: a dirty tree, the main checkout on another branch, a held merge lock, a merge in progress, a commit not in
// base, a second undo of the same merge, a track worktree, no terminal without --yes; (8) GIT-BISECT-1, at the end:
// lib/bisect.js runBisect finds the merge to undo (the 3rd of 5 breaks the command) and leaves the main checkout as it
// was (pure parts in lib/__tests__/bisect.test.ts); (5) a revert that conflicts is
// aborted (clean tree, same tip, task still done) with what to do by hand; (6) a revert that turns the base red exits 9
// with a base fix task, as a red merge does; (6b) a base gate that stops only at baseGate.timeoutSec leaves the
// base unverified at the revert (exit 0, BASE UNVERIFIED, no base fix task; JAM-1b); (7) a queue agent's `ravenseat undo <id>` is denied by the push guard.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and repo (QUEUE_GIT, QUEUE_ROOT). Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];
// Loads every file in lib/: red when one requires a file the revert took away.
const CHECK_JS =
  "const fs = require('fs'); const path = require('path');\n" +
  "for (const f of fs.readdirSync('lib').sort()) require(path.resolve('lib', f));\n" +
  "console.log('check ok');\n";

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-undo-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  // The repo's own setting, so the CLI's git calls (no -c here) see no line-ending changes on Windows either.
  g(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'check.js'), CHECK_JS);
  fs.writeFileSync(path.join(repo, 'lib', 'a.js'), "exports.name = () => 'a';\n");
  g(['add', '--', 'check.js', 'lib/a.js']);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Task[] = [];
  const writeQueue = () =>
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks }),
    );
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', gates: { quick: ['node check.js'] }, ...config }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_WAIT: 'off',
    GIT_AUTHOR_NAME: 'queue-test',
    GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test',
    GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
  } as NodeJS.ProcessEnv;
  for (const k of ['QUEUE_SCRATCHPAD', 'QUEUE_SESSION']) delete env[k];
  const run = (args: string[], { cwd = repo }: { cwd?: string } = {}) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd, timeout: 90_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] };
  const find = (id: string) => queue().tasks.find((t) => t.id === id) as Task;
  const tip = () => g(['rev-parse', 'develop']);
  /** A merged track: branch queue/<id> with the files, merged --no-ff into develop, the task done with merge_commit. */
  const merged = (id: string, files: Record<string, string | null>, extra: Record<string, unknown> = {}, { record = true } = {}) => {
    g(['checkout', '-q', '-b', `queue/${id}`]);
    for (const [f, text] of Object.entries(files)) {
      if (text === null) g(['rm', '-q', '--', f]);
      else {
        fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        fs.writeFileSync(path.join(repo, f), text);
        g(['add', '--', f]);
      }
    }
    g(['commit', '-q', '-m', `${id} work`]);
    g(['checkout', '-q', 'develop']);
    g(['merge', '-q', '--no-ff', '--no-edit', `queue/${id}`]);
    const sha = tip();
    tasks.push({
      id, status: 'done', title: `${id} title`, class: 'D', value: 5, files: Object.keys(files),
      done: '2026-11-01T00:00:00.000Z', ...(record ? { merge_commit: sha } : {}), ...extra,
    } as Task);
    writeQueue();
    return sha;
  };
  return { folder, repo, g, run, queue, find, tip, merged, tasks, writeQueue };
}

describe('ravenseat undo <id>: the plan and the revert', () => {
  it('--dry shows the merge and the later tasks that share a file or depend on it, and changes nothing', () => {
    const p = project();
    const m = p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n", 'lib/x.js': 'exports.x = 1;\n' });
    p.merged('B-1', { 'lib/x.js': 'exports.x = 2;\n' });
    p.merged('C-1', { 'lib/c.js': 'exports.c = 1;\n' }, { depends_on: ['A-1'] });
    p.merged('D-1', { 'lib/d.js': 'exports.d = 1;\n' });
    p.tasks.push({ id: 'E-1', status: 'waiting', title: 'E', class: 'D', value: 5, depends_on: ['A-1'] } as Task);
    p.writeQueue();
    const before = p.tip();
    const r = p.run(['undo', 'A-1', '--dry']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(m.slice(0, 12));
    expect(r.out).toMatch(/B-1.*lib\/x\.js/);
    expect(r.out).toMatch(/C-1.*depends on A-1/);
    expect(r.out).not.toMatch(/D-1/);
    expect(r.out).toMatch(/E-1/);
    expect(r.out).toMatch(/--dry: nothing was done/i);
    expect(p.tip()).toBe(before);
    expect(p.find('A-1').status).toBe('done');
  });

  it('--yes reverts the merge as one new commit, sets the task to waiting with a note and runs the base gate', () => {
    const p = project();
    const m = p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    const before = p.tip();
    const r = p.run(['undo', 'A-1', '--yes']);
    expect(r.code, r.out).toBe(0);
    const after = p.tip();
    expect(after).not.toBe(before);
    // One new commit on top of the old tip: nothing rewritten.
    expect(p.g(['rev-parse', `${after}^`])).toBe(before);
    expect(p.g(['log', '-1', '--format=%s', after])).toBe(`Undo A-1: revert merge ${m.slice(0, 12)}`);
    expect(p.g(['log', '-1', '--format=%B', after])).toMatch(/Queue: orchestrator/);
    expect(fs.readFileSync(path.join(p.repo, 'lib', 'a.js'), 'utf8')).toBe("exports.name = () => 'a';\n");
    expect(p.g(['status', '--porcelain', '--untracked-files=no'])).toBe('');
    const t = p.find('A-1');
    expect(t.status).toBe('waiting');
    expect(t.merge_commit).toBeUndefined();
    expect(t.undone).toEqual([expect.objectContaining({ merge_commit: m, revert_commit: after })]);
    expect((t.remarks as string[]).at(-1)).toMatch(/undone/);
    // The base gate ran on the new tip, as after a merge.
    const health = JSON.parse(fs.readFileSync(path.join(p.folder, 'base-health.json'), 'utf8'));
    expect(health.current).toMatchObject({ tip: after, status: 'green' });
    expect(r.out).toMatch(/BASE GREEN/);
    expect(r.out).toMatch(/not pushed/i);
  });

  it('without merge_commit the merge log finds the merge', () => {
    const p = project();
    const m = p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" }, {}, { record: false });
    const r = p.run(['undo', 'A-1', '--dry']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(m.slice(0, 12));
    expect(r.out).toMatch(/merge log/);
  });

  it('GITFLOW-1: a one-parent commit with the Queue-Task trailer (a squash merge) is reverted without -m 1', () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, 'lib', 'a.js'), "exports.name = () => 'S';\n");
    p.g(['add', '--', 'lib/a.js']);
    p.g(['commit', '-q', '-m', 'feat: the squashed S-1\n\nQueue-Task: S-1']);
    const s = p.tip();
    p.tasks.push({ id: 'S-1', status: 'done', title: 'S-1 title', class: 'D', value: 5, files: ['lib/a.js'], done: '2026-11-01T00:00:00.000Z' } as Task);
    p.writeQueue();
    const dry = p.run(['undo', 'S-1', '--dry']);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toMatch(new RegExp(`git revert ${s.slice(0, 12)} as ONE`));
    const r = p.run(['undo', 'S-1', '--yes']);
    expect(r.code, r.out).toBe(0);
    const after = p.tip();
    expect(p.g(['rev-parse', `${after}^`])).toBe(s);
    expect(p.g(['log', '-1', '--format=%s', after])).toBe(`Undo S-1: revert commit ${s.slice(0, 12)}`);
    expect(p.g(['log', '-1', '--format=%B', after])).not.toMatch(/-m 1/);
    expect(fs.readFileSync(path.join(p.repo, 'lib', 'a.js'), 'utf8')).toBe("exports.name = () => 'a';\n");
    expect(p.find('S-1').status).toBe('waiting');
  });

  it('a revert that turns the base red exits 9 with a base fix task, as a red merge does', () => {
    const p = project();
    p.merged('A-1', { 'lib/b.js': "exports.b = () => 'b';\n" });
    // B-1 builds on A-1's file without sharing it: the revert is clean, the base gate goes red.
    p.merged('B-1', { 'lib/c.js': "require('./b.js');\n" });
    const r = p.run(['undo', 'A-1', '--yes']);
    expect(r.code, r.out).toBe(9);
    expect(p.find('A-1').status).toBe('waiting');
    const health = JSON.parse(fs.readFileSync(path.join(p.folder, 'base-health.json'), 'utf8'));
    expect(health.current).toMatchObject({ tip: p.tip(), status: 'red' });
    expect(p.queue().tasks.some((t) => /BASE/.test(t.id))).toBe(true);
    // The red text names the undo and its way back, never a `revert -m 1` of the revert (not a merge commit).
    expect(r.out).toMatch(/after the undo of A-1 \(revert commit/);
    expect(r.out).toContain(`revert ${p.tip()}`);
    expect(r.out).not.toMatch(/revert -m 1 [0-9a-f]+;/);
  });
});

describe('ravenseat undo <id>: a base gate past its time budget (JAM-1b)', () => {
  it('the base gate after the revert stops only at baseGate.timeoutSec: exit 0, BASE UNVERIFIED, no base fix task', () => {
    // A gate that sleeps past the 2 s budget, ended by itself after 15 s at the latest (never left running).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-undo-sleep-'));
    temporary.push(dir);
    const sleeper = path.join(dir, 'sleep-gate.cjs');
    fs.writeFileSync(sleeper, "console.log('RUN  v3.2.4'); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 15000);\n");
    const p = project({ gates: { quick: [`node "${sleeper}"`] }, baseGate: { timeoutSec: 2 } });
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    const r = p.run(['undo', 'A-1', '--yes']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('BASE UNVERIFIED');
    expect(r.out).not.toContain('BASE RED');
    expect(p.find('A-1').status).toBe('waiting');
    const health = JSON.parse(fs.readFileSync(path.join(p.folder, 'base-health.json'), 'utf8'));
    expect(health.current).toMatchObject({ tip: p.tip(), status: 'unverified' });
    expect(p.queue().tasks.some((t) => /BASE/.test(t.id))).toBe(false);
  }, 120_000);
});

describe('ravenseat undo <id>: the refusals change nothing', () => {
  const refused = (p: ReturnType<typeof project>, args: string[], text: RegExp, opts = {}) => {
    const before = p.tip();
    const r = p.run(args, opts);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(text);
    expect(p.tip()).toBe(before);
    return r;
  };

  it('a dirty tree', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    fs.writeFileSync(path.join(p.repo, 'lib', 'a.js'), 'changed\n');
    const r = refused(p, ['undo', 'A-1', '--yes'], /uncommitted/);
    expect(r.out).toContain('lib/a.js'); // the whole name: the first line of git status starts with a space
    expect(p.find('A-1').status).toBe('done');
  });

  it('a git status that fails is not a clean tree (FAULT-MERGE-1)', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    // The user's own change: only git status would tell undo about it.
    fs.writeFileSync(path.join(p.repo, 'check.js'), `${CHECK_JS}// my change\n`);
    // A value git status cannot read: it exits 128, and git log, rev-parse and revert still work.
    p.g(['config', 'status.branch', 'notabool']);
    const r = refused(p, ['undo', 'A-1', '--yes'], /git status --porcelain --untracked-files=no failed/);
    expect(r.out).toContain('Nothing was done.');
    expect(p.find('A-1').status).toBe('done');
    expect(fs.readFileSync(path.join(p.repo, 'lib', 'a.js'), 'utf8')).toBe("exports.name = () => 'A';\n");
    expect(fs.readFileSync(path.join(p.repo, 'check.js'), 'utf8')).toContain('// my change');
  });

  it('the main checkout on another branch', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    p.g(['checkout', '-q', '-b', 'other']);
    const r = p.run(['undo', 'A-1', '--yes']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/on other, not develop/);
    expect(p.find('A-1').status).toBe('done');
  });

  it('a held merge lock', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    fs.writeFileSync(
      path.join(p.folder, 'merge.lock'),
      JSON.stringify({ pid: process.pid, host: os.hostname(), started: new Date().toISOString(), task: 'B-9', command: 'merge' }),
    );
    refused(p, ['undo', 'A-1', '--yes'], /merge B-9/);
    expect(fs.existsSync(path.join(p.folder, 'merge.lock'))).toBe(true);
  });

  it('a merge in progress in the main checkout', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    p.g(['checkout', '-q', '-b', 'side', 'develop~1']);
    fs.writeFileSync(path.join(p.repo, 'lib', 'a.js'), 'side\n');
    p.g(['commit', '-q', '-am', 'side']);
    p.g(['checkout', '-q', 'develop']);
    spawnSync('git', ['-C', p.repo, ...ID, 'merge', '--no-edit', 'side'], { encoding: 'utf8' });
    refused(p, ['undo', 'A-1', '--yes'], /merge is in progress/);
  });

  it('a recorded commit that is not in base', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    p.g(['checkout', '-q', '-b', 'loose']);
    fs.writeFileSync(path.join(p.repo, 'lib', 'z.js'), 'z\n');
    p.g(['add', '--', 'lib/z.js']);
    p.g(['commit', '-q', '-m', 'loose']);
    const loose = p.g(['rev-parse', 'HEAD']);
    p.g(['checkout', '-q', 'develop']);
    p.tasks[0].merge_commit = loose;
    p.writeQueue();
    refused(p, ['undo', 'A-1', '--yes'], /not in develop/);
  });

  it('a second undo of the same merge', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    expect(p.run(['undo', 'A-1', '--yes']).code).toBe(0);
    // Back to done by hand (as if merged again), but the merge log still names the old merge: refused.
    const q = p.queue();
    q.tasks[0].status = 'done';
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    refused(p, ['undo', 'A-1', '--yes'], /already undone/);
  });

  it('from a track worktree', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    const wt = path.join(p.folder, 'wt-B-2');
    p.g(['worktree', 'add', '-q', '-b', 'queue/B-2', wt]);
    refused(p, ['undo', 'A-1', '--yes'], /track/, { cwd: wt });
    expect(p.find('A-1').status).toBe('done');
  });

  it('no terminal and no --yes: nothing is done', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    refused(p, ['undo', 'A-1'], /--yes/);
    expect(p.find('A-1').status).toBe('done');
  });

  it('a task that is not merged', () => {
    const p = project();
    p.tasks.push({ id: 'W-1', status: 'waiting', title: 'W', class: 'D', value: 5 } as Task);
    p.writeQueue();
    refused(p, ['undo', 'W-1', '--yes'], /status waiting/);
  });

  it('bare undo is still the changelog undo', () => {
    const p = project();
    const r = p.run(['undo', '--show']);
    expect(r.out).not.toMatch(/merge commit/);
  });
});

describe('ravenseat undo <id>: a conflicting revert is aborted', () => {
  it('a later task changed the same lines: git revert --abort, the tip and the task stay, the text says what to do by hand', () => {
    const p = project();
    const m = p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    p.merged('B-1', { 'lib/a.js': "exports.name = () => 'B';\n" });
    const before = p.tip();
    const r = p.run(['undo', 'A-1', '--yes']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/conflict/i);
    expect(r.out).toMatch(/lib\/a\.js/);
    expect(r.out).toContain(`git revert -m 1 ${m}`);
    expect(p.tip()).toBe(before);
    expect(p.g(['status', '--porcelain', '--untracked-files=no'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'REVERT_HEAD'))).toBe(false);
    expect(p.find('A-1').status).toBe('done');
  });
});

describe('ravenseat undo <id>: a long or unreadable history (ARK-1 T2)', () => {
  it('finds the merge when the base log is over 1 MB', () => {
    const p = project();
    const m = p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    // A later commit with a 1.2 MB subject: the first-parent log is over the old 1 MB default buffer.
    const msg = path.join(p.folder, 'long-subject.txt');
    fs.writeFileSync(msg, `${'long subject '.repeat(100_000)}\n`);
    p.g(['commit', '-q', '--allow-empty', '-F', msg]);
    const r = p.run(['undo', 'A-1', '--dry']);
    expect(r.code, r.out.slice(0, 400)).toBe(0);
    expect(r.out).toContain(m.slice(0, 12));
  });

  it('says the log could not be read instead of "merge not found", and changes nothing', () => {
    const p = project();
    p.merged('A-1', { 'lib/a.js': "exports.name = () => 'A';\n" });
    const before = p.tip();
    // Take the first commit away: git log --first-parent cannot walk the history any more.
    const root = p.g(['rev-list', '--max-parents=0', 'develop']);
    const obj = path.join(p.repo, '.git', 'objects', root.slice(0, 2), root.slice(2));
    fs.chmodSync(obj, 0o644);
    fs.rmSync(obj);
    const r = p.run(['undo', 'A-1', '--dry']);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/could not read the history/i);
    expect(r.out).not.toMatch(/not found/i);
    expect(p.tip()).toBe(before);
  });
});

describe('a queue agent cannot undo', () => {
  it('the push guard denies `ravenseat undo <id>` for a track', () => {
    const track = { baseBranch: 'develop', agentType: 'track', branch: 'queue/A-1', knownPackage: () => false };
    for (const c of ['ravenseat undo A-1 --yes', 'ravenseat undo A-1 --dry', 'bash -c "ravenseat undo A-1 --yes"'])
      expect(PG.assess(c, track)?.decision, c).toBe('deny');
  });
});

// ---- GIT-BISECT-1 (acceptance 1 and 2): which merge to undo -------------------------------------------------------
const BI = require('../../../plugin/scripts/orchestrator/lib/bisect.js');
const BISECT_ID = [...ID, '-c', 'commit.gpgsign=false'];
// git for the seeded repo: no pointer to another repository or index (lib/bisect.js cleanEnv), a fixed author.
const BISECT_ENV = { ...BI.cleanEnv(process.env), GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid', GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid' } as NodeJS.ProcessEnv;
for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete BISECT_ENV[k];
// Red when a file named `broken` is in the tree.
const BISECT_CHECK = "process.exit(require('fs').existsSync('broken') ? 1 : 0);\n";

/** main with five queue merges (queue/T-1 .. T-5, --no-ff); T-3 adds `broken`. Uncommitted and staged work on top. */
function bisectRepo() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bisect-e2e-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...BISECT_ID, ...args], { encoding: 'utf8', env: BISECT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'main']);
  g(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'check.js'), BISECT_CHECK);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  g(['add', '--', 'check.js', '.gitignore']);
  g(['commit', '-q', '-m', 'start']);
  for (let n = 1; n <= 5; n++) {
    g(['switch', '-q', '-c', `queue/T-${n}`]);
    const file = n === 3 ? 'broken' : `f${n}.txt`;
    fs.writeFileSync(path.join(repo, file), `task ${n}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `feat(T-${n}): work ${n}`]);
    g(['switch', '-q', 'main']);
    g(['merge', '-q', '--no-ff', '-m', `Merge branch 'queue/T-${n}'`, `queue/T-${n}`]);
  }
  fs.writeFileSync(path.join(repo, 'check.js'), `${BISECT_CHECK}// edited, not staged\n`);
  fs.writeFileSync(path.join(repo, 'staged.txt'), 'staged\n');
  g(['add', '--', 'staged.txt']);
  // A dependency folder the staging copy links (and must never empty when the copy goes).
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  const tmpRoot = path.join(folder, 'tmp');
  fs.mkdirSync(tmpRoot);
  return { repo, g, tmpRoot };
}

const hashOf = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Everything of the main checkout a bisect could change. */
function checkoutState(repo: string, g: (args: string[]) => string) {
  const gitDir = path.join(repo, '.git');
  return {
    head: g(['rev-parse', 'HEAD']),
    branch: g(['symbolic-ref', 'HEAD']),
    // --no-optional-locks: the status itself never refreshes (writes) the index it compares.
    status: g(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--ignored']),
    index: hashOf(path.join(gitDir, 'index')),
    refs: g(['for-each-ref', '--format=%(refname) %(objectname)']),
    gitDirEntries: fs.readdirSync(gitDir).sort(),
    check: fs.readFileSync(path.join(repo, 'check.js'), 'utf8'),
    dep: fs.readFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'utf8'),
  };
}

describe('ravenseat bisect on a seeded main (GIT-BISECT-1)', () => {
  it('the 3rd of 5 merges breaks the command: bisect names T-3 and prints its undo line; the main checkout is untouched', () => {
    const { repo, g, tmpRoot } = bisectRepo();
    const before = checkoutState(repo, g);
    const steps: string[] = [];
    const r = BI.runBisect({
      gitRoot: repo,
      cmd: 'node check.js',
      base: 'main',
      tasks: [{ id: 'T-3', title: 'third task', owned_files: ['broken'] }],
      tmpRoot,
      onStep: (l: string) => steps.push(l),
    });
    expect(r.ok, `${r.reason} ${steps.join(' | ')}`).toBe(true);
    expect(r.subject).toBe("Merge branch 'queue/T-3'");
    expect(r.culprit).toEqual({ id: 'T-3', title: 'third task', files: ['broken'], known: true });
    const lines = BI.resultLines(r, { cli: 'ravenseat' });
    expect(lines).toContain('Task: T-3 "third task"');
    expect(lines).toContain('Undo it: ravenseat undo T-3');
    // Acceptance 2: the main checkout and index are as before, and the staging copy is gone.
    expect(checkoutState(repo, g)).toEqual(before);
    expect(fs.existsSync(path.join(repo, '.git', 'BISECT_LOG'))).toBe(false);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it('a good end that is red too, or a bad end that is green: no culprit, nothing touched', () => {
    const { repo, g, tmpRoot } = bisectRepo();
    const before = checkoutState(repo, g);
    const merges = g(['rev-list', '--first-parent', 'main']).split(/\r?\n/);
    // merges[0] is T-5's merge, merges[2] T-3's, merges[3] T-2's.
    const redGood = BI.runBisect({ gitRoot: repo, cmd: 'node check.js', base: 'main', good: merges[2], tmpRoot });
    expect(redGood.ok).toBe(false);
    expect(redGood.reason).toContain('red on the good end');
    const greenBad = BI.runBisect({ gitRoot: repo, cmd: 'node check.js', base: 'main', bad: merges[3], tmpRoot });
    expect(greenBad.ok).toBe(false);
    expect(greenBad.reason).toContain('not red on the bad end');
    expect(checkoutState(repo, g)).toEqual(before);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });
});
