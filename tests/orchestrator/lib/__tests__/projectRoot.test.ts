// =============================================================
// projectRoot.test.ts: how the scripts find the project (lib/projectRoot.js).
//
// Locks: a vendored install (scripts in <project>/scripts/orchestrator, queue.config.json in the project) behaves as
// before, also from a worktree's copy; a plugin install (scripts outside the project) finds the project from cwd, and
// from a linked worktree it finds the MAIN tree for the queue and the worktree as `tree`; QUEUE_ROOT always wins;
// CLAUDE_PROJECT_DIR is used when cwd is outside any repo. Real temp repos with `git worktree add`, no mocks of git.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveRoots, gitTree, samePath, queueActive, cliCommand } from '../../../../plugin/scripts/orchestrator/lib/projectRoot';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

// realpath: on macOS os.tmpdir() is a symlink (/var -> /private/var), and Windows may give a short 8.3 name.
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-root-')));
const project = path.join(base, 'project');
const worktree = path.join(project, '.claude', 'worktrees', 'EX-1');
const outside = path.join(base, 'outside'); // not a git repo
const plugin = path.join(base, 'plugin', 'scripts', 'orchestrator'); // a plugin's script folder, outside the project
const same = (a: string, b: string) => expect(samePath(a, b)).toBe(true);
const noEnv = {};

beforeAll(() => {
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(plugin, { recursive: true });
  git(project, 'init', '-q');
  fs.writeFileSync(path.join(project, 'README.md'), 'x\n');
  git(project, 'add', 'README.md');
  git(project, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  git(project, 'worktree', 'add', '-q', worktree, '-b', 'queue/EX-1');
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('gitTree', () => {
  it('finds the repo from a subfolder', () => {
    const t = gitTree(path.join(project, 'src'))!;
    same(t.top, project);
    same(t.main, project);
  });

  it('a linked worktree has itself as top and the main tree as main', () => {
    const t = gitTree(worktree)!;
    same(t.top, worktree);
    same(t.main, project);
  });

  it('null outside any repo', () => {
    expect(gitTree(outside)).toBeNull();
  });
});

describe('plugin install (scripts outside the project)', () => {
  it('main tree from cwd in the project', () => {
    const r = resolveRoots({ cwd: path.join(project, 'src'), env: noEnv, scriptDir: plugin });
    expect(r.mode).toBe('cwd');
    same(r.main, project);
    same(r.tree, project);
  });

  it('from a worktree: the queue stays in the main tree, tree is the worktree', () => {
    const r = resolveRoots({ cwd: worktree, env: noEnv, scriptDir: plugin });
    same(r.main, project);
    same(r.tree, worktree);
  });

  it('cwd outside any repo: CLAUDE_PROJECT_DIR', () => {
    const r = resolveRoots({ cwd: outside, env: { CLAUDE_PROJECT_DIR: worktree }, scriptDir: plugin });
    expect(r.mode).toBe('project-dir');
    same(r.main, project);
  });
});

describe('vendored install (scripts in <project>/scripts/orchestrator)', () => {
  const vendored = path.join(project, 'scripts', 'orchestrator');
  const vendoredInWorktree = path.join(worktree, 'scripts', 'orchestrator');
  beforeAll(() => fs.writeFileSync(path.join(project, 'queue.config.json'), '{}'));
  afterAll(() => fs.rmSync(path.join(project, 'queue.config.json')));

  it('uses the script location even when cwd is somewhere else', () => {
    const r = resolveRoots({ cwd: outside, env: noEnv, scriptDir: vendored });
    expect(r.mode).toBe('vendored');
    same(r.main, project);
    same(r.tree, project);
  });

  it("a worktree's own copy: main tree for the queue, the worktree as tree (as before)", () => {
    const r = resolveRoots({ cwd: outside, env: noEnv, scriptDir: vendoredInWorktree });
    same(r.main, project);
    same(r.tree, worktree);
  });
});

// GQ-1 item 2b (incident 07.12): a test in a worktree of Ravenseat's own repo ran gates.mjs in a temporary project, and
// the scripts at <main>/.claude/worktrees/<wt>/plugin/scripts/orchestrator were read as a vendored install of <main>: the
// run used the REAL project's config, evidence store and lock, and waited 47 min for the lock its own parent held.
describe('a run never shares the main project by accident', () => {
  const other = path.join(base, 'other');
  const pluginInWorktree = path.join(worktree, 'plugin', 'scripts', 'orchestrator');
  const vendored = path.join(project, 'scripts', 'orchestrator');
  beforeAll(() => {
    fs.writeFileSync(path.join(project, 'queue.config.json'), '{}');
    fs.mkdirSync(other, { recursive: true });
    git(other, 'init', '-q');
    fs.writeFileSync(path.join(other, 'queue.config.json'), '{}');
  });
  afterAll(() => fs.rmSync(path.join(project, 'queue.config.json')));

  it('a plugin checkout inside a worktree is not a vendored install of the main tree', () => {
    const r = resolveRoots({ cwd: other, env: noEnv, scriptDir: pluginInWorktree });
    expect(r.mode).toBe('cwd');
    same(r.main, other);
  });

  it('a vendored script run in another project with its own queue.config.json works on that project', () => {
    const r = resolveRoots({ cwd: other, env: noEnv, scriptDir: vendored });
    expect(r.mode).toBe('cwd');
    same(r.main, other);
  });

  // GQ-1-r1: the receive gate of GQ-1 ran in a worktree; a temp folder outside git then fell back to the main tree
  // (which has queue.config.json), so `init` outside git did not refuse and the write guard was not inert.
  it('a temp folder outside git, run by a plugin checkout in a worktree, never resolves to the main project', () => {
    const r = resolveRoots({ cwd: outside, env: noEnv, scriptDir: pluginInWorktree });
    expect(r.mode).toBe('fallback');
    same(r.main, path.join(worktree, 'plugin'));
    expect(samePath(r.main, project)).toBe(false);
  });

  it('a plain folder under .claude/worktrees that is not a git worktree is not vendored', () => {
    const fake = path.join(project, '.claude', 'worktrees', 'not-a-worktree');
    const fakeScripts = path.join(fake, 'scripts', 'orchestrator');
    fs.mkdirSync(fakeScripts, { recursive: true });
    fs.mkdirSync(path.join(fake, '.git'), { recursive: true }); // its own repo, not a worktree of project
    try {
      const r = resolveRoots({ cwd: outside, env: noEnv, scriptDir: fakeScripts });
      expect(r.mode).toBe('fallback');
      same(r.main, fake);
    } finally {
      fs.rmSync(fake, { recursive: true, force: true });
    }
  });

  it('a vendored script run from its own project, a worktree of it or outside any repo stays vendored', () => {
    expect(resolveRoots({ cwd: worktree, env: noEnv, scriptDir: vendored }).mode).toBe('vendored');
    expect(resolveRoots({ cwd: outside, env: noEnv, scriptDir: vendored }).mode).toBe('vendored');
  });
});

describe('overrides and fallback', () => {
  it('QUEUE_ROOT wins over everything', () => {
    const r = resolveRoots({ cwd: worktree, env: { QUEUE_ROOT: outside }, scriptDir: plugin });
    expect(r.mode).toBe('env');
    same(r.main, outside);
    same(r.tree, outside); // the worktree belongs to another repo than QUEUE_ROOT
  });

  it('QUEUE_ROOT pointing at the project keeps the worktree as tree', () => {
    const r = resolveRoots({ cwd: worktree, env: { QUEUE_ROOT: project }, scriptDir: plugin });
    same(r.tree, worktree);
  });

  it('no repo, no project dir: the old script-relative root', () => {
    const r = resolveRoots({ cwd: outside, env: noEnv, scriptDir: plugin });
    expect(r.mode).toBe('fallback');
    same(r.main, path.join(base, 'plugin'));
  });

  it('samePath ignores case only on Windows', () => {
    expect(samePath('/a/B', '/a/b', 'win32')).toBe(true);
    expect(samePath('/a/B', '/a/b', 'linux')).toBe(false);
  });

  it('samePath sees a short 8.3 Windows name and its long form as the same folder (RUNNER~1 on the CI runner)', () => {
    // git writes the long path into a worktree's .git file, while TEMP (and so QUEUE_ROOT) can hold the short name.
    const long = path.resolve('/Users/runneradmin/tmp/repo');
    const short = path.resolve('/Users/RUNNER~1/tmp/repo');
    const realpath = (p: string) => (path.resolve(p) === short ? long : path.resolve(p));
    expect(samePath(short, long, 'win32', { realpath })).toBe(true);
    expect(samePath(short, path.resolve('/Users/other/tmp/repo'), 'win32', { realpath })).toBe(false);
    // A path that does not exist is compared as written.
    const missing = () => { throw new Error('ENOENT'); };
    expect(samePath('/a/B', '/a/b', 'win32', { realpath: missing })).toBe(true);
  });
});

// MACOS-LINK-1: on macOS the temp folder /var is a link to /private/var, so QUEUE_ROOT held one spelling and the cwd the
// other. A junction on Windows is the same case.
describe('a folder reached through a link', () => {
  const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = path.join(base, 'project-link');
  const scripts = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const scriptsLink = path.join(base, 'scripts-link');
  beforeAll(() => {
    linkDir(project, linked);
    linkDir(scripts, scriptsLink);
  });
  // The links go first, so removing `base` never reaches the real scripts.
  afterAll(() => {
    fs.unlinkSync(linked);
    fs.unlinkSync(scriptsLink);
  });

  it('QUEUE_ROOT through a link, cwd in the real main checkout: tree and main are the same text', () => {
    const r = resolveRoots({ cwd: path.join(project, 'src'), env: { QUEUE_ROOT: linked }, scriptDir: plugin });
    expect(r.main).toBe(linked);
    expect(r.tree).toBe(r.main);
  });

  it('QUEUE_ROOT through a link, cwd in a linked worktree: tree is still the worktree', () => {
    const r = resolveRoots({ cwd: worktree, env: { QUEUE_ROOT: linked }, scriptDir: plugin });
    expect(r.main).toBe(linked);
    expect(r.tree).toBe(worktree);
  });

  // Each script answers a harmless call; with a start guard that misses the link it exits 0 and says nothing.
  it.each([
    ['statusline.mjs', [], 0, /^ctx - \|/],
    ['setup.mjs', ['--no-such-option'], 2, /unknown option/],
    ['cleanup-worktree.mjs', [], 2, /use: cleanup-worktree/],
    ['make-mission.mjs', [], 2,/--common/],
    ['cli/testRun.mjs', [], 2, /test <id>/],
    ['cli/runStop.mjs', ['stop'], 2, /Usage: ravenseat run stop/],
  ] as [string, string[], number, RegExp][])('%s started through a folder link runs', (script, args, code, says) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('QUEUE_')) delete env[k];
    const r = spawnSync(process.execPath, [path.join(scriptsLink, script), ...args], { cwd: project, input: '{}', encoding: 'utf8', env, windowsHide: true });
    expect(`${r.stdout}${r.stderr}`).toMatch(says);
    expect(r.status).toBe(code);
  });
});

describe('queueActive (the hooks exit at once when it is false)', () => {
  it('false in a repo without queue.config.json, true with it', () => {
    expect(queueActive({ env: noEnv, main: project })).toBe(false);
    fs.writeFileSync(path.join(project, 'queue.config.json'), '{}');
    try {
      expect(queueActive({ env: noEnv, main: project })).toBe(true);
    } finally {
      fs.rmSync(path.join(project, 'queue.config.json'));
    }
  });

  it('any QUEUE_* variable counts as an explicit queue', () => {
    expect(queueActive({ env: { QUEUE_FOLDER: outside }, main: project })).toBe(true);
  });

  it('a hook started outside a queue project says nothing and exits 0', () => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('QUEUE_')) delete env[k];
    delete env.CLAUDE_PROJECT_DIR;
    const r = spawnSync(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-read-guard.mjs')], {
      cwd: project,
      input: JSON.stringify({ agent_type: 'track', tool_input: { file_path: path.join(project, 'CLAUDE.md') } }),
      encoding: 'utf8',
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});

describe('ravenseat', () => {
  it('cliCommand: `ravenseat` for a plugin, the node form for a vendored install', () => {
    expect(cliCommand({ mode: 'cwd' })).toBe('ravenseat');
    expect(cliCommand({ mode: 'vendored' })).toBe('node scripts/orchestrator/ravenseat.mjs');
    expect(cliCommand({ mode: 'vendored', fromWorktree: true })).toBe('node <mainTree>/scripts/orchestrator/ravenseat.mjs');
  });

  it('dispatches: a queue command goes to queue.mjs, a script name to that script', () => {
    const ravenseat = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [ravenseat, ...args], {
        cwd: project,
        encoding: 'utf8',
        env: { ...process.env, QUEUE_ROOT: project, QUEUE_FOLDER: path.join(base, 'ravenseat-queue') },
      });
    expect(run('help', 'all').stdout).toContain('prepare-track');
    const init = run('init');
    expect(init.status, init.stderr).toBe(0);
    expect(fs.existsSync(path.join(base, 'ravenseat-queue', 'queue.json'))).toBe(true);
    // `ravenseat board --help` reaches queue-board.mjs (its usage line), not queue.mjs.
    expect(run('board', '--help').stdout).toContain('Kanban board');
  });
});
