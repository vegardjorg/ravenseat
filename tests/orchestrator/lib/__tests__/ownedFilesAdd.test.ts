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
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { BATCHED_FILES, newPathsThatExist, nextFreeId, ownTestFiles, takenIdHints } from '../../../../plugin/scripts/orchestrator/cli/add.mjs';

const require = createRequire(import.meta.url);
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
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

  // AUD-B3-2 (A11): env, key and credentials files are never a track's; the owner's own add is not stopped.
  it('a track never adds an env, key or secrets file; the owner does', () => {
    const o = task('A-1', 'running');
    const secret = ['.env', 'config/.env.local', 'secrets.json', 'id_rsa', 'certs/server.key'];
    const plan = OFA.addFilesPlan(o, [...secret, 'src/a.ts'], { protectedPaths: PROT, existsAtBase: () => false, autoGrant: () => 'agreed' });
    expect(plan.add).toEqual(['src/a.ts']);
    expect(plan.refused.map((r: { path: string; owner: boolean }) => [r.path, r.owner])).toEqual(secret.map((f) => [f, false]));
    expect(OFA.addFilesPlan(o, [...secret, 'src/a.ts'], { protectedPaths: PROT, existsAtBase: () => false, owner: true }).add).toEqual([...secret, 'src/a.ts']);
  });

  // ADDFILES-SECRET-NARROW-1 (owner 17.12: no new refusals beyond the irreversible): only the real secret files.
  it('a track adds source and test files named like secrets; the real secret files stay refused', () => {
    const o = task('A-1', 'running');
    const ordinary = ['src/secret.test.ts', 'src/credentials.ts', 'lib/secrets.ts', 'tests/secret.ts', '.env.example', 'docs/keys.md', 'src/key.ts'];
    const opts = { protectedPaths: PROT, existsAtBase: () => false, autoGrant: () => 'agreed' };
    const ok = OFA.addFilesPlan(o, ordinary, opts);
    expect(ok.refused).toEqual([]);
    expect(ok.add).toEqual(ordinary);
    const real = ['.env.production', 'a/b.pem', 'c.p12', 'd.PFX', 'id_rsa.pub', 'config/credentials.json', 'x/secrets.json', 'tls/server.key',
      // fix round 1 (security L2): the names grantDecision's rule covered stay refused
      'id_ed25519', '.ssh/id_ecdsa.pub', 'id_dsa', 'a/release.jks', 'b.keystore', '.npmrc', '.netrc', '.pypirc', '.envrc', '.pnpmfile.cjs', '.yarnrc.yml'];
    const no = OFA.addFilesPlan(o, real, opts);
    expect(no.add).toEqual([]);
    expect(no.refused.map((r: { path: string; reason: string }) => r.path)).toEqual(real);
    expect(no.refused.every((r: { reason: string }) => /secrets, env or key file/.test(r.reason))).toBe(true);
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
    // By what the task delivers, not by its class letter (KS-S77 gap#1:L2).
    expect(OFA.noOwnedFilesWarning(task('A-1', 'waiting', { delivery: 'report' }))).toBeNull();
    expect(OFA.noOwnedFilesWarning(task('A-1', 'waiting', { class: 'U', delivery: 'code' }))).toMatch(/^WARNING: A-1: class U with no owned_files/);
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

  it('a record is read only where it stands first, right after its time; the same words in other text are no grant', () => {
    const at = '2026-12-24T10:00:00.000Z';
    const added = OFA.addedRemark(['package.json'], { by: 'owner' });
    const granted = OFA.grantedRemark([{ path: 'package.json', reason: 'review-grant: x' }]);
    const read = (remark: string) => [OFA.addedDuringTrack({ remarks: [remark] }), OFA.grantedOf({ remarks: [remark] }).map((g: { path: string }) => g.path)];
    expect(read(`${at} ${added}`)).toEqual([['package.json'], []]);
    expect(read(`${at} ${granted}`)).toEqual([[], ['package.json']]);
    for (const before of ['(from hook:bot) ', 'bonus to the mission: ', `(from hook:bot) ${at} `])
      for (const record of [added, granted]) for (const time of ['', `${at} `]) expect(read(`${time}${before}${record}`), before).toEqual([[], []]);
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
    // RV-OF1: a list that is empty once canonical (only ./ and //) is no add either.
    expect(OFA.trackAddFilesArgs(['A-1', '--add-files', './'])).toBe(false);
    expect(OFA.trackAddFilesArgs(['A-1', '--add-files', 'src/a/.'])).toBe(false);
  });
});

describe('RV-OF1: protected names and canonical paths', () => {
  const STANDARD: string[] = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.protectedPaths;
  const nothingAtBase = () => false;

  it('B1: a NEW file in the code folder that a protected name, glob or migration rule matches is the owner\'s', () => {
    const o = task('A-1', 'running');
    const names = [
      'plugin/scripts/orchestrator/lib/CLAUDE.md',
      'plugin/scripts/orchestrator/queue.config.json',
      'plugin/scripts/orchestrator/cli/lefthook.yml',
      'plugin/scripts/orchestrator/vitest.config.mjs',
      'plugin/scripts/orchestrator/.npmrc',
      'plugin/scripts/orchestrator/cli/package.json',
      'plugin/scripts/orchestrator/lib/settings.queue.json',
      'plugin/scripts/orchestrator/lib/migrations/001_x.sql',
    ];
    // PROT replaces the defaults and has no .npmrc: there the floor (CLAUDE.md, lefthook.yml, queue.config.json ...), its
    // own names and the migration rule still hold.
    for (const [list, files] of [
      [STANDARD, names],
      [PROT, names.filter((f) => !f.endsWith('.npmrc'))],
    ] as [string[], string[]][]) {
      const plan = OFA.addFilesPlan(o, files, { protectedPaths: list, existsAtBase: nothingAtBase });
      expect(plan.add, JSON.stringify(plan.refused)).toEqual([]);
      expect(plan.refused.map((r: { path: string; owner: boolean }) => [r.path, r.owner])).toEqual(files.map((f) => [f, true]));
      for (const f of files) expect(OFA.mustConfirm(f, list, { existsAtBase: nothingAtBase }), f).toBe(true);
    }
    // The owner still adds them.
    expect(OFA.addFilesPlan(o, names, { protectedPaths: STANDARD, owner: true }).add).toEqual(names);
  });

  it('B1: a protected subfolder inside the code folder is the owner\'s; an ordinary new module stays the track\'s', () => {
    const o = task('A-1', 'running');
    const list = [...STANDARD, 'plugin/scripts/orchestrator/lib/rules/'];
    expect(OFA.addFilesPlan(o, ['plugin/scripts/orchestrator/lib/rules/new.js'], { protectedPaths: list, existsAtBase: nothingAtBase }).add).toEqual([]);
    const fresh = ['plugin/scripts/orchestrator/lib/newThing.js', 'plugin/scripts/orchestrator/lib/__tests__/newThing.test.ts','plugin/scripts/orchestrator/cli/newCmd.mjs'];
    expect(OFA.addFilesPlan(o, fresh, { protectedPaths: list, existsAtBase: nothingAtBase }).add).toEqual(fresh);
    // A folder above the code folder ("plugin/") protects it as a whole, the same as the code folder entry.
    expect(OFA.addFilesPlan(o, fresh, { protectedPaths: ['plugin/'], existsAtBase: nothingAtBase }).add).toEqual(fresh);
  });

  it('canonical paths: ./ and // segments are folded before every check, and the canonical form is stored', () => {
    expect(OFA.splitFiles('src//a.js,./src/./b.js,src/c/.,.//x.js,/abs.js,src\\\\d.js')).toEqual(['src/a.js', 'src/b.js', 'src/c/', 'x.js', '/abs.js', 'src/d.js']);
    expect(OFA.pathError(OFA.splitFiles('//server/x.js')[0])).toMatch(/absolute/);
    const atBase = OFA.baseLookup('plugin/scripts/orchestrator/lib/queueConfig.js\n');
    const o = task('A-1', 'running', { owned_files: ['src/a.js'] });
    const tasks = [o, task('B-1', 'running', { owned_files: ['src/b/'] })];
    const plan = OFA.addFilesPlan(
      o,
      OFA.splitFiles('plugin//scripts/orchestrator/lib/./queueConfig.js,src/./a.js,src//b/x.js,src//routes.js,plugin/scripts/orchestrator//lib/CLAUDE.md,src/./new.js,plugin/scripts/orchestrator/./x/'),
      { tasks, protectedPaths: STANDARD, existsAtBase: atBase, isHotspot: (p: string) => p === 'src/routes.js' },
    );
    expect(plan.add).toEqual(['src/new.js']);
    expect(plan.already).toEqual(['src/a.js']);
    const why = Object.fromEntries(plan.refused.map((r: { path: string; reason: string }) => [r.path, r.reason]));
    expect(why['plugin/scripts/orchestrator/lib/queueConfig.js']).toMatch(/existing file/);
    expect(why['plugin/scripts/orchestrator/lib/CLAUDE.md']).toMatch(/guard or config/);
    expect(why['src/b/x.js']).toMatch(/B-1/);
    expect(why['src/routes.js']).toMatch(/hotspot/);
    expect(why['plugin/scripts/orchestrator/x/']).toMatch(/folder/);
    // Another task's entry in a non-canonical form still overlaps.
    const odd = [o, task('C-1', 'running', { owned_files: ['./lib//c.js'] })];
    expect(OFA.addFilesPlan(o, ['lib/c.js'], { tasks: odd }).refused[0].reason).toMatch(/C-1/);
  });
});

describe('RV-OF1: the push guard reads a track\'s own task ids', () => {
  const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
  const ctx = (branch: string | null, extra: Record<string, unknown> = {}) => ({
    branch,
    baseBranch: 'main',
    branchPrefix: 'queue/',
    agentType: 'track',
    guardedTypes: new Set(),
    migrations: {},
    deployCommands: [],
    ...extra,
  });

  it('the id of its own branch passes, as before', () => {
    expect(PG.assess('ravenseat edit A-1 --add-files src/a.js', ctx('queue/A-1', { trackTaskIds: () => [] }))).toBe(null);
  });

  it('a track on a shared branch adds to every task on that branch; another task is refused with its own ids named', () => {
    const c = ctx('queue/batch-0912f', { trackTaskIds: () => ['OF-1', 'OF-2'] });
    expect(PG.assess('ravenseat edit OF-2 --add-files src/a.js,lib/b.js', c)).toBe(null);
    expect(PG.assess('ravenseat edit OF-1 --add-files src/a.js', c)).toBe(null);
    const other = PG.assess('ravenseat edit B-1 --add-files src/a.js', c);
    expect(other?.decision).toBe('deny');
    expect(other?.reason).toMatch(/B-1 is not this track's task/);
    expect(other?.reason).toContain('batch-0912f, OF-1, OF-2');
  });

  it('a broken task list never widens: only the branch id counts', () => {
    const c = ctx('queue/A-1', {
      trackTaskIds: () => {
        throw new Error('broken');
      },
    });
    expect(PG.assess('ravenseat edit A-1 --add-files src/a.js', c)).toBe(null);
    expect(PG.assess('ravenseat edit B-1 --add-files src/a.js', c)?.decision).toBe('deny');
  });

  it('a clear refusal line for the wrong form and for a call outside a track branch', () => {
    const folder = PG.assess('ravenseat edit A-1 --add-files src/', ctx('queue/A-1', { trackTaskIds: () => [] }));
    expect(folder?.decision).toBe('deny');
    expect(folder?.reason).toMatch(/edit <your id> --add-files a,b/);
    expect(folder?.reason).toMatch(/no folder/);
    const byOwner = PG.assess('ravenseat edit A-1 --add-files src/a.js --by owner', ctx('queue/A-1'));
    expect(byOwner?.decision).toBe('deny');
    const onMain = PG.assess('ravenseat edit A-1 --add-files src/a.js', ctx('main', { trackTaskIds: () => ['A-1'] }));
    expect(onMain?.decision).toBe('deny');
    expect(onMain?.reason).toMatch(/own track worktree/);
    const noBranch = PG.assess('ravenseat edit A-1 --add-files src/a.js', ctx(null));
    expect(noBranch?.decision).toBe('deny');
  });

  it('taskIdsOnBranch reads the queue file: the tasks whose branch is this one; a missing or broken file gives none', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-of1-'));
    try {
      const file = path.join(dir, 'queue.json');
      const tasks = [
        task('OF-1', 'running', { branch: 'queue/batch-0912f' }),
        task('OF-2', 'review', { branch: 'queue/batch-0912f' }),
        task('OF-3', 'running', { branch: 'queue/OF-3' }),
        task('OF-4', 'cancelled', { branch: 'queue/batch-0912f' }),
        // Review M1: a proposal or waiting task can carry a branch field its author set; only started tasks count.
        task('OF-5', 'proposed', { branch: 'queue/batch-0912f' }),
        task('OF-6', 'waiting', { branch: 'queue/batch-0912f' }),
      ];
      fs.writeFileSync(file, JSON.stringify({ tasks }));
      expect(PG.taskIdsOnBranch('queue/batch-0912f', { file })).toEqual(['OF-1', 'OF-2']);
      expect(PG.taskIdsOnBranch('queue/none', { file })).toEqual([]);
      expect(PG.taskIdsOnBranch(null, { file })).toEqual([]);
      fs.writeFileSync(file, '{ not json');
      expect(PG.taskIdsOnBranch('queue/batch-0912f', { file })).toEqual([]);
      expect(PG.taskIdsOnBranch('queue/batch-0912f', { file: path.join(dir, 'missing.json') })).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('queue.mjs (a temporary queue)', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const d of temporary.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  /** GRANT-ASK-LESS-1: with the grants off, only a file that is new on the base is the track's to add. */
  const GRANTS_OFF = { merge: { autoAgreed: false } };
  function project(tasks: Task[], config: object = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-files-add-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    seedQueue(data, { projects: {}, tasks });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ protectedPaths: PROT, baseBranch: 'main', ...config }));
    const env = cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl') });
    const gitIn = (cwd: string) => (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', env: cleanEnv() });
    // The base branch (main) holds an existing orchestrator module: with GRANTS_OFF only the owner adds it (fix round 1, H2).
    const base = gitIn(root);
    base('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'plugin', 'scripts', 'orchestrator', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'plugin', 'scripts', 'orchestrator', 'lib', 'autoAgreed.js'), '// base\n');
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
    expect(r.out).toMatch(/^WARNING: N-1: \d+ warnings: .*class K with no owned_files;/m);
    const full = p.ravenseat(['add', '--warnings', 'N-1']).out;
    expect(full).toMatch(/WARNING: N-1: class K with no owned_files\. After the start/);
    expect(full).toContain('edit N-1 --files plugin/scripts/orchestrator/cli/x.mjs');
    expect(full).not.toMatch(/N-1: class K with no owned_files: nothing is promised/);
  });

  it('add grants no named file to a task that hands in a report, whatever its class (DELIVERY-KIND-1)', () => {
    const p = project([]);
    const mission = 'Read plugin/scripts/orchestrator/lib/new-module.js and say where it is wrong.';
    const tasks = [
      { ...task('N-1', 'waiting'), mission },
      { ...task('N-2', 'waiting'), mission, delivery: 'report' },
    ];
    const r = p.ravenseat(['add', '--json', JSON.stringify({ tasks: [tasks[1]] })]);
    expect(r.code, r.out).toBe(0);
    const code = p.ravenseat(['add', '--json', JSON.stringify({ tasks: [tasks[0]] })]);
    expect(code.code, code.out).toBe(0);
    const files = Object.fromEntries(p.read().tasks.map((t) => [t.id, t.owned_files ?? []]));
    expect(files).toEqual({ 'N-1': ['plugin/scripts/orchestrator/lib/new-module.js'], 'N-2': [] });
  });

  it('OWNED-FILES-AUTO-1: add puts the test of an owned source in owned_files; one another active task owns keeps the NOTE', () => {
    const p = project([started({ owned_files: ['src/invoice.test.js'] })]);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: p.root, stdio: 'pipe', env: cleanEnv() });
    fs.mkdirSync(path.join(p.root, 'src'));
    for (const n of ['report', 'invoice']) {
      fs.writeFileSync(path.join(p.root, 'src', `${n}.js`), '// source\n');
      fs.writeFileSync(path.join(p.root, 'src', `${n}.test.js`), `import './${n}.js';\n`);
    }
    git('add', 'src');
    git('commit', '-q', '-m', 'src');
    const r = p.ravenseat(['add', '--approved', '--json', JSON.stringify({ tasks: [task('N-1', 'waiting', { owned_files: ['src/report.js', 'src/invoice.js'] })] })]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('AUTO-GRANT: N-1 also owns the test file(s) of its source files: src/report.test.js (no other active task owns them)');
    expect(r.out).toMatch(/^WARNING: N-1: \d+ warnings: files to add if the track changes them: \S.* edit N-1 --add-files src\/invoice\.test\.js;/m);
    expect(p.ravenseat(['add', '--warnings', 'N-1']).out).toMatch(/NOTE: N-1: owns source file\(s\) whose test file on the base branch it does not own: src\/invoice\.js -> src\/invoice\.test\.js/);
    const o = p.read().tasks.find((x) => x.id === 'N-1')!;
    expect(o.owned_files).toEqual(['src/report.js', 'src/invoice.js', 'src/report.test.js']);
    expect(OFA.grantedOf(o)).toEqual([{ path: 'src/report.test.js', reason: 'follow-on-test: the test of the owned file src/report.js' }]);
    expect(p.timeRows()).toContain('files-auto-granted');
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

  // EDIT-FILES-MULTI-1 (FR-60): `--files a b c` kept only a; the space form now takes every path up to the next flag.
  it('--files and --add-files take every path of the space form, up to the next flag', () => {
    const p = project([task('A-1', 'waiting', { owned_files: ['src/a.js'] })]);
    const r = p.ravenseat(['edit', 'A-1', '--files', 'src/x.js', 'src/y.js', 'src/z.js', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(p.read().tasks[0].owned_files).toEqual(['src/x.js', 'src/y.js', 'src/z.js']);
    const add = p.ravenseat(['edit', 'A-1', '--add-files', 'src/m.js', 'src/n.js,src/o.js', '--by', 'owner']);
    expect(add.code, add.out).toBe(0);
    expect(p.read().tasks[0].owned_files).toEqual(['src/x.js', 'src/y.js', 'src/z.js', 'src/m.js', 'src/n.js', 'src/o.js']);
  });

  it('fix round 1: a track cannot add a folder or an existing orchestrator module (H1, H2)', () => {
    const p = project([started()], GRANTS_OFF);
    const r = p.ravenseat(['edit', 'A-1', '--add-files', 'supabase/,src/,plugin/scripts/orchestrator/lib/autoAgreed.js'], p.tree);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT ADDED: supabase/ (a folder');
    expect(r.out).toContain('NOT ADDED: plugin/scripts/orchestrator/lib/autoAgreed.js (a guard or config file, or an existing file');
    expect(r.out).toContain('edit A-1 --add-files supabase/,src/,plugin/scripts/orchestrator/lib/autoAgreed.js --by owner');
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('fix round 2: a tag named after the base (H1) and a case variant (M1) do not make an existing module new', () => {
    const p = project([started()], GRANTS_OFF);
    const base = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: p.root, stdio: 'pipe', env: cleanEnv() });
    // A root commit without the module, and a tag `main` on it: git resolves refs/tags/main before refs/heads/main.
    base('checkout', '-q', '--orphan', 'empty');
    base('rm', '-rq', '--cached', 'plugin');
    base('commit', '-q', '--allow-empty', '-m', 'empty');
    base('tag', 'main');
    base('checkout', '-q', '-f', 'main');
    for (const f of ['plugin/scripts/orchestrator/lib/autoAgreed.js', 'plugin/scripts/orchestrator/lib/AutoAgreed.js']) {
      const r = p.ravenseat(['edit', 'A-1', '--add-files', f], p.tree);
      expect(r.code, `${f}: ${r.out}`).toBe(1);
      expect(r.out).toContain(`NOT ADDED: ${f} (a guard or config file, or an existing file`);
    }
    expect(p.read().tasks[0].owned_files).toEqual([]);
  });

  it('fix round 3: a GIT_DIR from the caller and a refs/replace object do not decide the base (H1)', () => {
    const p = project([started()], GRANTS_OFF);
    const gitIn = (cwd: string) => (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8', env: cleanEnv() });
    const f = 'plugin/scripts/orchestrator/lib/autoAgreed.js';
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
    const p = project([started()], GRANTS_OFF);
    const f = 'plugin/scripts/orchestrator/lib/autoAgreed.js';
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
    const r = p.ravenseat(['edit', 'A-1', '--add-files', 'package.json,plugin/hooks/hooks.json'], p.tree);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT ADDED: package.json');
    // OWNER-YES-RUN-1: the real refusal has one owner question, the command for after the yes, and no "!" line.
    expect(r.out.match(/Ask the owner in chat: "May A-1 own package\.json, plugin\/hooks\/hooks\.json\?/g)).toHaveLength(1);
    expect(r.out).toContain('edit A-1 --add-files package.json,plugin/hooks/hooks.json --by owner --owner-said "<');
    expect(r.out).not.toMatch(/! ?ravenseat/);
    expect(p.read().tasks[0].owned_files).toEqual([]);
    const own = p.ravenseat(['edit', 'A-1', '--add-files', 'package.json,plugin/hooks/hooks.json', '--by', 'owner']);
    expect(own.code, own.out).toBe(0);
    expect(p.read().tasks[0].owned_files).toEqual(['package.json', 'plugin/hooks/hooks.json']);
    // GRANT-AUTO-3: a hook script is a review-grant for the track, logged with its reason.
    const hook = p.ravenseat(['edit', 'A-1', '--add-files', 'plugin/hooks/h.mjs'], p.tree);
    expect(hook.code, hook.out).toBe(0);
    expect(hook.out).toMatch(/AUTO-GRANT \(merge\.autoAgreed, logged as "files-auto-granted"\): plugin\/hooks\/h\.mjs \(review-grant: /);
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

  it('OF-1c: a track on a shared branch adds files to every task on that branch; another task is refused', () => {
    const on = { started: '2026-12-09T09:00:00.000Z', branch: 'queue/batch-x' };
    const p = project([task('X-1', 'running', on), task('X-2', 'review', on), task('C-1', 'running', { started: on.started })]);
    execFileSync('git', ['checkout', '-q', '-b', 'queue/batch-x'], { cwd: p.tree, stdio: 'pipe', env: cleanEnv() });
    const one = p.ravenseat(['edit', 'X-1', '--add-files', 'src/x1.js'], p.tree);
    expect(one.code, one.out).toBe(0);
    const two = p.ravenseat(['edit', 'X-2', '--add-files', 'src/x2.js'], p.tree);
    expect(two.code, two.out).toBe(0);
    const third = p.ravenseat(['edit', 'C-1', '--add-files', 'src/c.js'], p.tree);
    expect(third.code).toBe(1);
    expect(third.out).toMatch(/only to its own task \(this worktree is queue\/batch-x\)/);
    expect(p.read().tasks.map((x) => x.owned_files)).toEqual([['src/x1.js'], ['src/x2.js'], []]);
  });
});

// FIXUSER-7 (FR-71, FR-87): pure rules of cli/add.mjs, no process. FR-67 (a missing owned path that is not marked new)
// is already a WARNING at add from lib/startChecks.js ownedPathLines (PLAN-1/OWN-1), so it is not repeated here.
describe('add: the test file of an owned source file (OWNED-FILES-AUTO-1, ownTestFiles)', () => {
  const T1 = 'packages/a/test/report.test.ts';
  const texts: Record<string, string> = {
    [T1]: "import { report } from '../src/report';",
    'packages/b/test/report.test.ts': "import { report } from '../src/report';",
    'packages/a/test/other.test.ts': "import { report } from '../src/report';",
  };
  const run = (extra: Partial<Task> = {}, o: Record<string, unknown> = {}) => {
    const t = task('N-1', 'waiting', { owned_files: ['packages/a/src/report.ts'], ...extra });
    const r = ownTestFiles([t], { baseFiles: Object.keys(texts), tasks: [t], protectedPaths: PROT, config: {}, readText: (p: string) => texts[p] ?? null, ...o });
    return { t, r };
  };

  it('adds the test named like the source that imports it, in one line; not the same name in another package, nor another test', () => {
    const { t, r } = run();
    expect(t.owned_files).toEqual(['packages/a/src/report.ts', T1]);
    expect(r).toHaveLength(1);
    expect(r[0].line.split('\n')).toHaveLength(1);
    expect(r[0].line).toContain(T1);
  });

  it.each([
    ['another active task owns the test', {}, { tasks: [task('B-1', 'review', { owned_files: [T1], agent: 'a' })] }],
    ['the mission forbids it', { mission: `Fix the report. Do not touch ${T1}.` }, {}],
    ['a hotspot', {}, { isHotspot: (p: string) => p === T1 }],
    ['a guard test in the registry', {}, { readText: (p: string) => (p === '.ravenseat/guards.json' ? JSON.stringify({ guards: [{ fixture: T1 }] }) : (texts[p] ?? null)) }],
    ['the test imports another file', {}, { readText: (p: string) => (p === T1 ? "import '../src/other';" : null) }],
    ['git could not list the base files', {}, { baseFiles: null }],
    ['the task is a proposal', { status: 'proposed' }, {}],
    ['merge.autoAgreed is off', {}, { config: { merge: { autoAgreed: false } } }],
    ['a guard command does not name its test files', {}, { readText: (p: string) => (p === '.ravenseat/guards.json' ? JSON.stringify({ guards: [{ command: 'npm test' }] }) : (texts[p] ?? null)) }],
  ])('adds nothing when %s', (_label, extra, o) => {
    const { t, r } = run(extra, o);
    expect(r).toEqual([]);
    expect(t.owned_files).toEqual(['packages/a/src/report.ts']);
  });

  it('a batched task is not grown past the files a batch packs', () => {
    const owned = ['packages/a/src/report.ts', ...Array.from({ length: BATCHED_FILES - 1 }, (_, i) => `docs/${i}.md`)];
    expect(run({ batched: true, owned_files: owned }).r).toEqual([]);
    // Exactly the limit is still fine.
    expect(run({ batched: true, owned_files: owned.slice(0, -1) }).t.owned_files).toHaveLength(BATCHED_FILES);
    expect(run({ owned_files: owned }).r).toHaveLength(1);
  });
});

describe('add: a "(new)" path that exists, and the next free id (FIXUSER-7)', () => {
  const tracked = ['plugin/scripts/orchestrator/lib/timeLogArchive.js', 'plugin/scripts/orchestrator/cli/add.mjs', 'tests/a/b.test.ts', 'README.md'];

  it('refuses a "(new)" path in backticks or with "(new file)" that exists, naming it', () => {
    const e1 = newPathsThatExist([{ id: 'T-1', mission: 'Write `plugin/scripts/orchestrator/cli/add.mjs` (new).' }], { tracked });
    expect(e1).toHaveLength(1);
    expect(e1[0]).toContain('plugin/scripts/orchestrator/cli/add.mjs');
    const e2 = newPathsThatExist([{ id: 'T-2', mission: 'tests/a/b.test.ts (new file) holds the tests.' }], { tracked });
    expect(e2).toHaveLength(1);
  });

  it('refuses a short "(new)" path whose full path exists, naming the existing path', () => {
    const e = newPathsThatExist([{ id: 'TIMES-ROTATE-1', mission: 'Create lib/timeLogArchive.js (new) for the rotation.' }], { tracked });
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('plugin/scripts/orchestrator/lib/timeLogArchive.js');
    expect(e[0]).toContain('TIMES-ROTATE-1');
  });

  it('accepts a full "(new)" path that does not exist, even when another folder has the same name', () => {
    expect(newPathsThatExist([{ id: 'T-3', mission: 'plugin/scripts/orchestrator/lib/newThing.js (new)' }], { tracked })).toEqual([]);
    // Starts with a top-level folder of the repo: a full path, so a file of the same name elsewhere is no match.
    expect(newPathsThatExist([{ id: 'T-4', mission: 'tests/lib/timeLogArchive.js (new)' }], { tracked })).toEqual([]);
  });

  it('names the next free id with the same prefix, counting queue, archived and same-add ids as taken', () => {
    const taken = ['FIXUSER-1', 'FIXUSER-7', 'FIXUSER-3', 'OTHER-9'];
    expect(nextFreeId('FIXUSER-7', taken)).toBe('FIXUSER-8');
    expect(nextFreeId('FIXUSER-2', [...taken, 'FIXUSER-8'])).toBe('FIXUSER-9');
    expect(nextFreeId('SETTINGS-CUT-B2', ['SETTINGS-CUT-B2'])).toBe('SETTINGS-CUT-B3');
    expect(nextFreeId('SETTINGS-CUT-C', ['SETTINGS-CUT-C'])).toBe('SETTINGS-CUT-C-2');
    expect(nextFreeId('X', ['X', 'X-2', 'x-3'])).toBe('X-4');
  });

  it('gives one hint line per taken id, archived ids included, and none for a free id', () => {
    const queue = { tasks: [{ id: 'A-1' }, { id: 'A-2' }], archived: { 'A-3': '2026-12-01 done' } };
    const lines = takenIdHints([{ id: 'A-1' }, { id: 'A-3' }, { id: 'B-1' }], queue);
    expect(lines).toHaveLength(2);
    // Two taken ids never get the same suggestion.
    expect(lines[0]).toMatch(/A-1.*A-4/);
    expect(lines[1]).toMatch(/A-3.*A-5/);
    expect(takenIdHints([{ id: 'B-1' }], queue)).toEqual([]);
    expect(takenIdHints([{}, null], queue)).toEqual([]);
  });
});
