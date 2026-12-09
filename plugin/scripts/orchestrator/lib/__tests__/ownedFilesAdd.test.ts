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
  it('a track adds a free file, also an ordinary source file in the protected orchestrator folder', () => {
    const o = task('A-1', 'running', { owned_files: ['src/a.js'] });
    const plan = OFA.addFilesPlan(o, ['src/b.js', 'plugin/scripts/orchestrator/lib/x.js', 'src/a.js'], { protectedPaths: PROT });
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
    expect(OFA.trackAddFilesArgs(['A-1', '--add-files', 'src/a.js,lib/b/'])).toBe(true);
    expect(OFA.trackAddFilesArgs(['--add-files', 'src/a.js', 'A-1'])).toBe(true);
    for (const args of [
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
    fs.writeFileSync(configFile, JSON.stringify({ protectedPaths: PROT }));
    const env = cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl') });
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: tree, stdio: 'pipe' });
    g('init', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const ravenseat = (args: string[], cwd = root) => runNode(QUEUE, args, { env, cwd, timeoutMs: 60_000 });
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
