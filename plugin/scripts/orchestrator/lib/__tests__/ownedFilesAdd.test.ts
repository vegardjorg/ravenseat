// =============================================================
// ownedFilesAdd.test.ts: owned files at add, during the track and at receive (OF-1, plans/friction-log.md FR-40).
//
// Why: CCD-1 and LG-1 were added with owned_files [] and the mission line "ravenseat edit adds them", but owned_files
// is locked after the start and the merge stops on every unowned protected path: the track could not add its files and
// the delivery needed the owner for 11 files. Tested: the pure rules (lib/ownedFilesAdd.js), `add` printing the WARNING
// with a ready --files suggestion, `edit --add-files` from a track worktree (free files in, guard and config files and
// another task's files out, never a removal), and the push guard's track form. queue.mjs runs against a temporary queue.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const OFA = require('../ownedFilesAdd.js');

const QUEUE = path.resolve(__dirname, '..', '..', 'queue.mjs');
const PROT = ['plugin/scripts/orchestrator/', 'plugin/hooks/', '.github/', 'package.json', 'vitest.config.*'];

type Task = Record<string, unknown> & { id: string; status: string };
const task = (id: string, status: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: 'core',
  class: 'K',
  value: 5,
  content_min: 90,
  mission: `Do ${id}.`,
  status,
  depends_on: [],
  waiting_on: [],
  owned_files: [],
  owner_db: [],
  shared_patch: [],
  ...extra,
});

describe('the rules (pure)', () => {
  it('a track adds a free file, also a NEW source file in the protected plugin orchestrator folder', () => {
    const o = task('A-1', 'running', { owned_files: ['src/a.js'] });
    const plan = OFA.addFilesPlan(o, ['src/b.js', 'plugin/scripts/orchestrator/lib/x.js', 'src/a.js'], { protectedPaths: PROT, existsAtBase: () => false });
    expect(plan.error).toBeNull();
    expect(plan.add).toEqual(['src/b.js', 'plugin/scripts/orchestrator/lib/x.js']);
    expect(plan.already).toEqual(['src/a.js']);
    expect(plan.refused).toEqual([]);
  });

  it('guard and config files are the owner\'s; the owner adds them', () => {
    const o = task('A-1', 'running');
    const files = ['plugin/hooks/h.mjs', '.github/workflows/ci.yml', 'package.json', 'vitest.config.ts', 'plugin/scripts/orchestrator/lib/pushGuard.js', 'plugin/scripts/orchestrator/'];
    const plan = OFA.addFilesPlan(o, files, { protectedPaths: PROT });
    expect(plan.add).toEqual([]);
    expect(plan.refused.map((r: { path: string; owner: boolean }) => [r.path, r.owner])).toEqual(files.map((f) => [f, true]));
    expect(OFA.addFilesPlan(o, files, { protectedPaths: PROT, owner: true }).add).toEqual(files);
  });

  it('a file another active task owns, a hotspot and a path outside the repo are refused for everyone', () => {
    const o = task('A-1', 'running');
    const tasks = [o, task('B-1', 'running', { owned_files: ['src/b/'] }), task('C-1', 'done', { owned_files: ['src/c.js'] })];
    const plan = OFA.addFilesPlan(o, ['src/b/x.js', 'src/c.js', 'src/routes.js', '../x.js', 'C:/x.js', 'src/*.js'], {
      tasks,
      protectedPaths: PROT,
      isHotspot: (p: string) => p === 'src/routes.js',
      owner: true,
    });
    expect(plan.add).toEqual(['src/c.js']);
    const why = Object.fromEntries(plan.refused.map((r: { path: string; reason: string }) => [r.path, r.reason]));
    expect(why['src/b/x.js']).toMatch(/B-1/);
    expect(why['src/routes.js']).toMatch(/hotspot/);
    expect(why['../x.js']).toMatch(/repo-relative/);
    expect(why['C:/x.js']).toMatch(/absolute/);
    expect(why['src/*.js']).toMatch(/glob/);
  });

  it('H1 (fix round 1): a track never adds a folder, protected or not; the owner does', () => {
    const o = task('A-1', 'running');
    const folders = ['src/', 'supabase/', 'apps/x/', 'plugin/scripts/orchestrator/lib/'];
    const plan = OFA.addFilesPlan(o, folders, { protectedPaths: PROT, existsAtBase: () => false });
    expect(plan.add).toEqual([]);
    expect(plan.refused.map((r: { path: string; owner: boolean; reason: string }) => [r.path, r.owner, /folder/.test(r.reason)])).toEqual(
      folders.map((f) => [f, true, true]),
    );
    expect(OFA.addFilesPlan(o, ['src/', 'supabase/'], { protectedPaths: PROT, owner: true }).add).toEqual(['src/', 'supabase/']);
  });

  it('H2 (fix round 1): an existing file in the plugin orchestrator folder and anything in the installed floor are the owner\'s', () => {
    const o = task('A-1', 'running');
    const atBase = new Set(['plugin/scripts/orchestrator/lib/queueConfig.js', 'plugin/scripts/orchestrator/lib/shellCommands.js']);
    const existsAtBase = (p: string) => atBase.has(p);
    const files = [...atBase, 'scripts/orchestrator/lib/queueConfig.js', 'scripts/orchestrator/lib/new.js'];
    const plan = OFA.addFilesPlan(o, files, { protectedPaths: PROT, existsAtBase });
    expect(plan.add).toEqual([]);
    expect(plan.refused.map((r: { path: string; owner: boolean }) => [r.path, r.owner])).toEqual(files.map((f) => [f, true]));
    // A new module and its test are the track's; without a base answer every file counts as existing (fail closed).
    const fresh = ['plugin/scripts/orchestrator/lib/new.js', 'plugin/scripts/orchestrator/lib/__tests__/new.test.ts'];
    expect(OFA.addFilesPlan(o, fresh, { protectedPaths: PROT, existsAtBase }).add).toEqual(fresh);
    expect(OFA.addFilesPlan(o, fresh, { protectedPaths: PROT }).add).toEqual([]);
  });

  it('fix round 2: the base lookup ignores case, and no answer (an error) means every file exists (M1, L1)', () => {
    const at = OFA.baseLookup('plugin/scripts/orchestrator/lib/queueConfig.js\nplugin/scripts/orchestrator/cli/x.mjs\n');
    expect(at('plugin/scripts/orchestrator/lib/QueueConfig.js')).toBe(true);
    expect(at('plugin/scripts/orchestrator/lib/queueconfig.JS')).toBe(true);
    expect(at('plugin/scripts/orchestrator/lib/new.js')).toBe(false);
    expect(OFA.baseLookup('')('plugin/scripts/orchestrator/lib/new.js')).toBe(false);
    expect(OFA.baseLookup(null)('plugin/scripts/orchestrator/lib/new.js')).toBe(true);
    expect(OFA.baseLookup(undefined)('x.js')).toBe(true);
  });

  it('a done or cancelled task, and an empty list, are errors', () => {
    expect(OFA.addFilesPlan(task('A-1', 'done'), ['x.js']).error).toMatch(/done/);
    expect(OFA.addFilesPlan(task('A-1', 'running'), []).error).toMatch(/--add-files/);
  });

  it('add: the WARNING for no owned_files says what happens and gives the ready --files with the protected paths named', () => {
    const line = OFA.noOwnedFilesWarning(task('A-1', 'waiting'), {
      protectedPaths: PROT,
      named: ['src/a.js', 'plugin/scripts/orchestrator/cli/x.mjs', 'package.json'],
    });
    expect(line).toMatch(/^WARNING: A-1: class K with no owned_files\. /);
    expect(line).toMatch(/merge stops on every protected path/);
    expect(line).toContain('ravenseat edit A-1 --files plugin/scripts/orchestrator/cli/x.mjs,package.json');
    expect(line).toContain('"folder/" allowed');
    expect(OFA.noOwnedFilesWarning(task('A-1', 'waiting', { owned_files: ['x.js'] }))).toBeNull();
    expect(OFA.noOwnedFilesWarning(task('A-1', 'waiting', { class: 'U' }))).toBeNull();
    expect(OFA.noOwnedFilesWarning(task('A-1', 'waiting'))).toContain('--files <files>.');
  });

  it('receive: the files added during the track, and ONE ready owner command for the unowned protected paths', () => {
    const o = task('A-1', 'review', {
      owned_files: ['src/a.js', 'plugin/scripts/orchestrator/lib/x.js'],
      remarks: [`2026-12-09T10:00:00.000Z ${OFA.addedRemark(['plugin/scripts/orchestrator/lib/x.js'])}`],
    });
    const tasks = [o, task('B-1', 'running', { owned_files: ['plugin/scripts/orchestrator/lib/b.js'] })];
    const changed = ['src/a.js', 'plugin/scripts/orchestrator/lib/x.js', 'plugin/scripts/orchestrator/lib/b.js', 'package.json', '.github/ci.yml', 'docs/x.md'];
    const lines = OFA.receiveLines(o, changed, { tasks, protectedPaths: PROT });
    expect(lines[0]).toBe('OWNED FILES: A-1 added 1 file(s) during the track: plugin/scripts/orchestrator/lib/x.js. The review reads them as part of the task.');
    expect(lines[1]).toContain('A-1 changes 2 protected path(s) it does not own');
    expect(lines[1]).toContain('ravenseat edit A-1 --add-files package.json,.github/ci.yml --by owner');
    expect(OFA.receiveLines(task('A-1', 'review', { owned_files: ['src/'] }), ['src/a.js'], { protectedPaths: PROT })).toEqual([]);
  });

  it('the push guard form: only `<id> --add-files <plain list>`', () => {
    expect(OFA.trackAddFilesArgs(['A-1', '--add-files', 'src/a.js,lib/b.js'])).toBe(true);
    for (const args of [
      // L1 (fix round 1): the CLI reads the id first, so another order is no; H1: never a folder.
      ['--add-files', 'src/a.js', 'A-1'],
      ['A-1', '--add-files', 'src/a.js,lib/b/'],
      ['A-1', '--add-files', 'src/a.js', '--by', 'owner'],
      ['A-1', '--files', 'src/a.js'],
      ['A-1', '--add-files', '../x.js'],
      ['A-1', '--add-files', 'src/$(x).js'],
      ['A-1', '--json', '{}'],
      ['A-1'],
    ])
      expect(OFA.trackAddFilesArgs(args), args.join(' ')).toBe(false);
  });
});

describe('queue.mjs (a temporary queue)', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const d of temporary.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function project(tasks: Task[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-files-add-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify({ tasks, projects: {}, resolved: [] }, null, 2));
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ protectedPaths: PROT, baseBranch: 'main' }));
    const env = cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl') });
    const gitIn = (cwd: string) => (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', env: cleanEnv() });
    // The base branch (main) holds an existing orchestrator module: only the owner adds it (fix round 1, H2).
    const base = gitIn(root);
    base('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'plugin', 'scripts', 'orchestrator', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'plugin', 'scripts', 'orchestrator', 'lib', 'queueConfig.js'), '// base\n');
    base('add', 'plugin');
    base('commit', '-q', '-m', 'base');
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    const g = gitIn(tree);
    g('init', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const ravenseat = (args: string[], cwd = root, extra: Record<string, string> = {}) =>
      runNode(QUEUE, args, { env: { ...env, ...extra }, cwd, timeoutMs: 60_000 });
    const read = () => JSON.parse(fs.readFileSync(path.join(data, 'queue.json'), 'utf8')) as { tasks: Task[] };
    const timeRows = () => (fs.existsSync(path.join(root, 'times.jsonl')) ? fs.readFileSync(path.join(root, 'times.jsonl'), 'utf8') : '');
    return { root, tree, ravenseat, read, timeRows };
  }
  const started = (extra: Partial<Task> = {}) => task('A-1', 'running', { started: '2026-12-09T09:00:00.000Z', ...extra });

  it('add warns about a task with no owned_files, with the protected path the mission names as --files', () => {
    const p = project([]);
    const t = { ...task('N-1', 'waiting'), mission: 'Change plugin/scripts/orchestrator/cli/x.mjs and src/y.js.' };
    const r = p.ravenseat(['add', '--json', JSON.stringify({ tasks: [t] })]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/WARNING: N-1: class K with no owned_files\. After the start/);
    expect(r.out).toContain('edit N-1 --files plugin/scripts/orchestrator/cli/x.mjs');
    expect(r.out).not.toMatch(/N-1: class K with no owned_files: nothing is promised/);
  });

  it('a track adds a free file to its own task after the start; --files (replace) stays locked', () => {
    const p = project([started({ owned_files: ['src/a.js'] })]);
    const r = p.ravenseat(['edit', 'A-1', '--add-files', 'src/b.js,plugin/scripts/orchestrator/lib/x.js'], p.tree);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('A-1 owned_files: added src/b.js, plugin/scripts/orchestrator/lib/x.js');
    const o = p.read().tasks[0];
    expect(o.owned_files).toEqual(['src/a.js', 'src/b.js', 'plugin/scripts/orchestrator/lib/x.js']);
    expect(String((o.remarks as string[]).at(-1))).toContain('files added during the track: src/b.js, plugin/scripts/orchestrator/lib/x.js (by track)');
    expect(p.timeRows()).toContain('files-added');
    const locked = p.ravenseat(['edit', 'A-1', '--files', 'src/z.js'], p.tree);
    expect(locked.code).toBe(1);
    expect(locked.out).toMatch(/track worktree/);
    expect(p.read().tasks[0].owned_files).toEqual(['src/a.js', 'src/b.js', 'plugin/scripts/orchestrator/lib/x.js']);
  });

  it('fix round 1: a track cannot add a folder or an existing orchestrator module (H1, H2)', () => {
    const p = project([started()]);
    const r = p.ravenseat(['edit', 'A-1', '--add-files', 'supabase/,src/,plugin/scripts/orchestrator/lib/queueConfig.js'], p.tree);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT ADDED: supabase/ (a folder');
    expect(r.out).toContain('NOT ADDED: plugin/scripts/orchestrator/lib/queueConfig.js (a guard or config file, or an existing file');
    expect(r.out).toContain('edit A-1 --add-files supabase/,src/,plugin/scripts/orchestrator/lib/queueConfig.js --by owner');
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('fix round 2: a tag named after the base (H1) and a case variant (M1) do not make an existing module new', () => {
    const p = project([started()]);
    const base = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: p.root, stdio: 'pipe', env: cleanEnv() });
    // A root commit without the module, and a tag `main` on it: git resolves refs/tags/main before refs/heads/main.
    base('checkout', '-q', '--orphan', 'empty');
    base('rm', '-rq', '--cached', 'plugin');
    base('commit', '-q', '--allow-empty', '-m', 'empty');
    base('tag', 'main');
    base('checkout', '-q', '-f', 'main');
    for (const f of ['plugin/scripts/orchestrator/lib/queueConfig.js', 'plugin/scripts/orchestrator/lib/QueueConfig.js']) {
      const r = p.ravenseat(['edit', 'A-1', '--add-files', f], p.tree);
      expect(r.code, `${f}: ${r.out}`).toBe(1);
      expect(r.out).toContain(`NOT ADDED: ${f} (a guard or config file, or an existing file`);
    }
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('fix round 3: a GIT_DIR from the caller and a refs/replace object do not decide the base (H1)', () => {
    const p = project([started()]);
    const gitIn = (cwd: string) => (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8', env: cleanEnv() });
    const f = 'plugin/scripts/orchestrator/lib/queueConfig.js';
    // A fake repo whose main has no orchestrator folder, named by GIT_DIR.
    const fake = path.join(p.root, 'fake');
    fs.mkdirSync(fake);
    const fg = gitIn(fake);
    fg('init', '-q', '-b', 'main');
    fg('commit', '-q', '--allow-empty', '-m', 'empty');
    const viaEnv = p.ravenseat(['edit', 'A-1', '--add-files', f], p.tree, { GIT_DIR: path.join(fake, '.git') });
    expect(viaEnv.code, viaEnv.out).toBe(1);
    expect(viaEnv.out).toContain(`NOT ADDED: ${f} (a guard or config file, or an existing file`);
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('fix round 3: a refs/replace object does not decide the base (H1)', () => {
    const p = project([started()]);
    const f = 'plugin/scripts/orchestrator/lib/queueConfig.js';
    const base = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: p.root, stdio: 'pipe', encoding: 'utf8', env: cleanEnv() });
    // A replace object that swaps main's commit for one with an empty tree.
    const emptyTree = execFileSync('git', ['mktree'], { cwd: p.root, input: '', encoding: 'utf8', env: cleanEnv() }).trim();
    const empty = base('commit-tree', emptyTree, '-m', 'empty').trim();
    base('replace', base('rev-parse', 'refs/heads/main').trim(), empty);
    const viaReplace = p.ravenseat(['edit', 'A-1', '--add-files', f], p.tree);
    expect(viaReplace.code, viaReplace.out).toBe(1);
    expect(viaReplace.out).toContain(`NOT ADDED: ${f} (a guard or config file, or an existing file`);
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('a guard or config file is refused for the track with the ready owner command; the owner adds it', () => {
    const p = project([started()]);
    const r = p.ravenseat(['edit', 'A-1', '--add-files', 'package.json,plugin/hooks/h.mjs'], p.tree);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT ADDED: package.json');
    expect(r.out).toContain('edit A-1 --add-files package.json,plugin/hooks/h.mjs --by owner');
    expect(p.read().tasks[0].owned_files).toEqual([]);
    const own = p.ravenseat(['edit', 'A-1', '--add-files', 'package.json,plugin/hooks/h.mjs', '--by', 'owner']);
    expect(own.code, own.out).toBe(0);
    expect(p.read().tasks[0].owned_files).toEqual(['package.json', 'plugin/hooks/h.mjs']);
  });

  it('a track cannot add to another task, nor take a file another active task owns', () => {
    const p = project([started(), task('B-1', 'running', { started: '2026-12-09T09:00:00.000Z', owned_files: ['src/b.js'] })]);
    const other = p.ravenseat(['edit', 'B-1', '--add-files', 'src/x.js'], p.tree);
    expect(other.code).toBe(1);
    expect(other.out).toMatch(/only to its own task/);
    const taken = p.ravenseat(['edit', 'A-1', '--add-files', 'src/b.js'], p.tree);
    expect(taken.code).toBe(1);
    expect(taken.out).toMatch(/owned by the active task B-1/);
    expect(p.read().tasks.map((x) => x.owned_files)).toEqual([[], ['src/b.js']]);
  });
});
