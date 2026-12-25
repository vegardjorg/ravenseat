// ECO-3: worktree.copyFiles copies the listed gitignored files from the main tree into a new worktree; a tracked file, a
// path outside the repo, a symlink, a file git does not ignore or one over 1 MB is refused with a reason; a copied file
// is never one git would commit (ignored and untracked only), and the merge guard's check refuses a branch that changes
// one, so it never reaches the base branch, the review package or a report built from the diff.
// A unit test: two temporary folders stand in for the main tree and the worktree, and git's two answers (tracked,
// ignored) come from a table, so no process is started (lib/worktreeSetup.js asks git itself in prepare-track).
// The last block is the exception: `pick` of a hand run (cli/run.mjs handWorktree) when the worktree folder was deleted by
// hand, through the real command and a real git repo in a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { execFileSync, spawnSync } from 'node:child_process';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cleanEnv, cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const WS = require(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib/worktreeSetup.js'));

const SECRET = 'DATABASE_URL=postgres://fake-user:fake-pass@localhost/db';
const TRACKED = new Set(['tracked.env']);
const IGNORED = ['.env.local', '.env.test', 'config/local.json', 'big.env', 'linked.env', 'linkdir/'];
/** git's answers as the main repo's .gitignore would give them; 'odd.env' stands for a git that could not tell. */
const fakeGit = {
  tracked: (_dir: string, rel: string) => TRACKED.has(rel),
  ignored: (_dir: string, rel: string) =>
    rel === 'odd.env' ? 'error' : IGNORED.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p)) ? 'yes' : 'no',
};

let tmp = '';
let main = '';
let wt = '';
const put = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const copy = (list: unknown) => WS.copyFiles({ main, worktree: wt, list, git: fakeGit });

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-copyfiles-')));
  main = path.join(tmp, 'main');
  wt = path.join(tmp, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  put(main, '.env.local', `${SECRET}\n`);
  put(main, 'config/local.json', '{"key":"fake-key"}\n');
  put(main, 'tracked.env', 'X=1\n');
  put(main, 'notignored.env', 'Y=2\n');
  put(main, 'odd.env', 'Y=3\n');
  put(main, 'big.env', 'x'.repeat(WS.MAX_BYTES + 1));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('worktree.copyFiles', () => {
  it('copies an ignored file (also in a subfolder) and refuses the rest with a reason', () => {
    const r = copy(['.env.local', 'config/local.json', 'tracked.env', '../outside.env', '/etc/passwd', 'C:/x.env', 'notignored.env', 'odd.env', 'big.env', '.env.test', '*.env', '.git/config', 3]);
    expect(r.copied).toEqual(['.env.local', 'config/local.json']);
    expect(fs.readFileSync(path.join(wt, '.env.local'), 'utf8')).toBe(`${SECRET}\n`);
    expect(fs.readFileSync(path.join(wt, 'config', 'local.json'), 'utf8')).toBe('{"key":"fake-key"}\n');
    const reasons = Object.fromEntries(r.refused.map((x: { path: string; reason: string }) => [x.path, x.reason]));
    expect(reasons).toEqual({
      'tracked.env': 'git tracks it',
      '../outside.env': 'a path outside the repo',
      '/etc/passwd': 'an absolute path, outside the repo',
      'C:/x.env': 'an absolute path, outside the repo',
      'notignored.env': 'git does not ignore it in the worktree',
      'odd.env': 'git could not check it',
      'big.env': 'over 1 MB',
      '.env.test': 'missing in the main tree',
      '*.env': 'a pattern, not one file',
      '.git/config': 'inside .git',
      '3': 'not a path',
    });
    expect(fs.existsSync(path.join(wt, 'tracked.env'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'notignored.env'))).toBe(false);
  });

  it('keeps a file already in the worktree and never overwrites it', () => {
    put(wt, '.env.local', 'MINE=1\n');
    expect(copy(['.env.local'])).toEqual({ copied: [], kept: ['.env.local'], refused: [] });
    expect(fs.readFileSync(path.join(wt, '.env.local'), 'utf8')).toBe('MINE=1\n');
  });

  it('refuses a linked file and a file under a linked folder, on either side (junctions: no symlink rights needed)', () => {
    fs.mkdirSync(path.join(tmp, 'elsewhere'));
    put(tmp, 'elsewhere/a.env', 'Z=3\n');
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(main, 'linkdir'), 'junction');
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(main, 'linked.env'), 'junction');
    expect(copy(['linkdir/a.env', 'linked.env'])).toEqual({
      copied: [],
      kept: [],
      refused: [
        { path: 'linkdir/a.env', reason: 'a symlinked folder on the way' },
        { path: 'linked.env', reason: 'a symlink' },
      ],
    });
    // A worktree folder that links somewhere else (node_modules is one): never written through.
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(wt, 'linkdir'), 'junction');
    expect(copy(['linkdir/b.env']).refused).toEqual([{ path: 'linkdir/b.env', reason: 'a symlinked folder in the worktree' }]);
    expect(fs.existsSync(path.join(tmp, 'elsewhere', 'b.env'))).toBe(false);
  });

  it('the status lines name paths and reasons, never contents; no list copies nothing', () => {
    const lines = WS.copyLines({ copied: ['.env.local'], kept: [], refused: [{ path: 'tracked.env', reason: 'git tracks it' }] });
    expect(lines).toEqual(['copied 1 file(s) (worktree.copyFiles)', 'WARNING worktree.copyFiles tracked.env not copied: git tracks it']);
    expect(lines.join('\n')).not.toContain('fake-pass');
    expect(copy(undefined)).toEqual({ copied: [], kept: [], refused: [] });
    expect(copy('.env.local').refused).toEqual([{ path: 'worktree.copyFiles', reason: 'not a list of paths' }]);
  });
});

describe('a copied file never reaches a commit, the review package or a report', () => {
  it('only a file git ignores and does not track is copied, so git add -A never takes one', () => {
    const asked: string[] = [];
    const spy = {
      tracked: (dir: string, rel: string) => (asked.push(`tracked ${dir === wt ? 'wt' : 'main'} ${rel}`), fakeGit.tracked(dir, rel)),
      ignored: (dir: string, rel: string) => (asked.push(`ignored ${dir === wt ? 'wt' : 'main'} ${rel}`), fakeGit.ignored(dir, rel)),
    };
    fs.rmSync(path.join(wt, 'config'), { recursive: true, force: true });
    const r = WS.copyFiles({ main, worktree: wt, list: ['config/local.json'], git: spy });
    expect(r.copied).toEqual(['config/local.json']);
    // Tracked is asked on both sides, ignored on the worktree's side (its branch's .gitignore decides what a commit takes).
    expect(asked).toEqual(['tracked wt config/local.json', 'tracked main config/local.json', 'ignored wt config/local.json']);
  });

  it('the merge guard check refuses a branch that changes a listed file (an ignore rule that changed, a forced add)', () => {
    const list = ['.env.local', 'config/local.json'];
    const changes = [
      { status: 'M', paths: ['feature.txt'] },
      { status: 'A', paths: ['.env.local'] },
      { status: 'R', paths: ['old.txt', 'config/local.json'] },
    ];
    expect(WS.copiedFileViolations(changes, list)).toEqual([
      { path: '.env.local', reason: 'a worktree.copyFiles file (a local secret copy); it is never committed' },
      { path: 'config/local.json', reason: 'a worktree.copyFiles file (a local secret copy); it is never committed' },
    ]);
    expect(WS.copiedFileViolations(changes, [])).toEqual([]);
    expect(WS.isCopiedFile('./config\\local.json', list)).toBe(true);
    // The file lists a review package or a report is built from leave them out.
    expect(WS.withoutCopiedFiles(['feature.txt', '.env.local'], list)).toEqual(['feature.txt']);
  });

  it('the review package builder (writeReviewIndex) gets a diff without the copied file, even one force-added', () => {
    const RI = require(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib/reviewIndex.js'));
    const list = ['.env.local', 'config/local.json'];
    const diff = [
      'diff --git a/feature.txt b/feature.txt',
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/feature.txt',
      '@@ -0,0 +1 @@',
      '+work',
      'diff --git a/.env.local b/.env.local',
      'new file mode 100644',
      'index 0000000..2222222',
      '--- /dev/null',
      '+++ b/.env.local',
      '@@ -0,0 +1 @@',
      `+${SECRET}`,
      'diff --git a/old.txt b/config/local.json',
      'similarity index 90%',
      'rename from old.txt',
      'rename to config/local.json',
      '',
    ].join('\n');
    const stripped = WS.stripCopiedFromDiff(diff, list);
    expect(stripped).not.toContain('fake-pass');
    expect(stripped).not.toContain('config/local.json');
    expect(stripped).toContain('+work');
    expect(WS.stripCopiedFromDiff(diff, [])).toBe(diff);
    // The real package writer, on an in-memory fs: no patch and no index row for the copied files.
    const written = new Map<string, string>();
    const memFs = { mkdirSync: () => undefined, writeFileSync: (f: string, t: string) => void written.set(f, t) };
    const { entries } = RI.writeReviewIndex({ folder: path.join(tmp, 'pkg'), diff: stripped, fs: memFs });
    expect(entries.map((e: { file: string }) => e.file)).toEqual(['feature.txt']);
    expect([...written.values()].join('\n')).not.toContain('fake-pass');
    expect([...written.values()].join('\n')).not.toContain('.env.local');
  });

  it('a copied file is dropped also when its header is ambiguous, quoted or without the a/ b/ prefix (fails closed)', () => {
    const list = ['my secrets/x b/.env', '.env.local'];
    const section = (header: string) => [header, 'new file mode 100644', '--- /dev/null', '+++ b/x', '@@ -0,0 +1 @@', '+fake-pass=1', ''].join('\n');
    const keep = section('diff --git a/feature.txt b/feature.txt').replace('fake-pass=1', 'work');
    for (const header of [
      'diff --git a/my secrets/x b/.env b/my secrets/x b/.env', // " b/" inside the path: the lazy split read "my secrets/x"
      'diff --git ".env.local" ".env.local"', // no prefix, quoted
      'diff --git .env.local .env.local', // diff.noprefix
      'diff --git c/.env.local w/.env.local', // diff.mnemonicPrefix
      'diff --git "a/.env.local" "b/.env.local"',
    ]) {
      const stripped = WS.stripCopiedFromDiff(keep + section(header), list);
      expect(stripped, header).not.toContain('fake-pass');
      expect(stripped, header).toContain('+work');
    }
  });

  it('the configured list is read from the config, cleaned, and empty when unset', () => {
    expect(WS.configuredList({ worktree: { copyFiles: ['.env.local', '../x', 'a\\b.env'] } })).toEqual(['.env.local', 'a/b.env']);
    expect(WS.configuredList({})).toEqual([]);
  });
});

describe('pick after the worktree folder was deleted by hand (git still lists it)', () => {
  const QUEUE = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue.mjs');

  /** A repo with a codex task CX1 whose worktree exists on queue/CX1, at the base; the test deletes the folder. */
  function handRun(name: string) {
    const folder = path.join(tmp, name);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const g = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: cleanEnvNoGit(),
        windowsHide: true,
      }).trim();
    g('init', '-q', '-b', 'develop');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const task = { id: 'CX1', title: 'Task CX1', domain: 'client', class: 'K', status: 'waiting', client: 'codex', mission: 'Do CX1.', depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [], added_at: '2026-12-18T08:00:00.000Z' };
    seedQueue(folder, { tasks: [task] });
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'develop' }));
    const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const folderOf = (id: string) => path.join(repo, '.claude', 'worktrees', `queue-${id}`);
    g('worktree', 'add', '-q', '-b', 'queue/CX1', folderOf('CX1'));
    return {
      g,
      folderOf,
      gone: (id: string) => fs.rmSync(folderOf(id), { recursive: true, force: true }),
      listed: () => g('worktree', 'list', '--porcelain'),
      status: () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0].status,
      pick: () => {
        const r = spawnSync(process.execPath, [QUEUE, 'pick', 'CX1', '--by', 'owner', '--scratchpad', path.join(folder, 'scratch')], { encoding: 'utf8', env, cwd: folder, timeout: 100_000, windowsHide: true });
        return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
      },
    };
  }

  // e2e-ok: only the real git knows whether its own stale record stops git worktree add
  it('pick makes the worktree again and clears only that stale record', () => {
    const p = handRun('stale');
    p.g('worktree', 'add', '-q', '-b', 'queue/OTHER', p.folderOf('OTHER'));
    p.gone('CX1');
    p.gone('OTHER');
    const r = p.pick();
    expect(r.code, r.text).toBe(0);
    expect(p.status()).toBe('picked');
    expect(p.g('-C', p.folderOf('CX1'), 'branch', '--show-current')).toBe('queue/CX1');
    expect(p.listed()).toContain('branch refs/heads/queue/OTHER');
  }, 120_000);

  // e2e-ok: the refusals must leave the queue file and git's own records as they were
  it('a branch with work, or a locked record, still stops the pick and nothing is cleared', () => {
    const p = handRun('kept');
    p.g('worktree', 'lock', p.folderOf('CX1'));
    p.gone('CX1');
    const locked = p.pick();
    expect(locked.code).not.toBe(0);
    expect(locked.text).toMatch(/^CX1 is not picked: .*queue-CX1 is gone, but git has its record locked; .*git worktree unlock "[^"]*queue-CX1".*$/);
    expect(p.status()).toBe('waiting');
    expect(p.listed()).toContain('branch refs/heads/queue/CX1');

    p.g('worktree', 'unlock', p.folderOf('CX1'));
    const work = p.g('commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'work');
    p.g('update-ref', 'refs/heads/queue/CX1', work);
    const ahead = p.pick();
    expect(ahead.code).not.toBe(0);
    expect(ahead.text).toMatch(/^CX1 is not picked: branch queue\/CX1 is at [0-9a-f]{8}, not at the base .*$/);
    expect(p.status()).toBe('waiting');
    expect(p.g('rev-parse', 'queue/CX1')).toBe(work);
    expect(p.listed()).toContain('branch refs/heads/queue/CX1');
  }, 120_000);
});
