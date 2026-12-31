// =============================================================
// localSamples.test.ts: the three local check samples measure what their names say (PLUGIN-FIX-1):
// migration-safety, bundle-size and bootstrap-codegen in plugin/docs/queue/hooks-examples/.
//
// Locks: (1) migration-safety names dropped tables and columns of Knex, Rails, Alembic and Django and a DELETE without
// WHERE, not a DROP CONSTRAINT and not the rollback part of a migration; a file git shows no text for is named as not
// checked; with nothing found the note says what it can read; (2) bundle-size measures an uncommitted bundle in the task's
// worktree, never in the main folder, and says "not built" without a size when there is none; it adds up a folder or a pattern,
// and builds only with BUNDLE_BUILD; (3) bootstrap-codegen never runs drizzle-kit, which writes migration files; (4) notify-sound
// says "no sound played" when it played none. Unit level: no child process (git, the build and the sound are functions passed
// in; hookMergeSpawn.test.ts has the real git and the real builds).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const EX = '../../../../plugin/docs/queue/hooks-examples';
const require = createRequire(import.meta.url);
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const temps: string[] = [];
function tempDir() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-local-samples-')));
  temps.push(d);
  return d;
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** The diff git gives for a new file with these lines. */
const added = (file: string, lines: string[]) =>
  [`diff --git a/${file} b/${file}`, 'new file mode 100644', '--- /dev/null', `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');

describe('migration-safety', () => {
  const load = () => import(`${EX}/migration-safety.mjs`);
  const noteOf = async (file: string, lines: string[]): Promise<string> => (await load()).answerFor(added(file, lines)).note;

  it.each([
    ['Knex', 'db/migrations/1_x.js', "  await knex.schema.dropTable('users');", 'Knex dropTable'],
    ['Knex', 'db/migrations/1_x.ts', "  await knex.schema.dropTableIfExists('users');", 'Knex dropTable'],
    ['Knex', 'db/migrations/1_x.js', "  return knex.schema.table('users', (t) => t.dropColumn('email'));", 'Knex dropColumn'],
    ['Knex', 'db/migrations/1_x.js', "    t.dropColumns('email', 'phone');", 'Knex dropColumn'],
    ['Rails', 'db/migrate/1_x.rb', '    drop_table :users', 'Rails drop_table'],
    ['Rails', 'db/migrate/1_x.rb', '    remove_column :users, :email, :string', 'Rails remove_column'],
    ['Rails', 'db/migrate/1_x.rb', '    remove_columns :users, :email, :phone', 'Rails remove_column'],
    ['Alembic', 'alembic/versions/1_x.py', "    op.drop_table('users')", 'Alembic drop_table'],
    ['Alembic', 'alembic/versions/1_x.py', "    op.drop_column('users', 'email')", 'Alembic drop_column'],
    ['Alembic', 'migrations/versions/1_x.py', "        batch_op.drop_column('email')", 'Alembic drop_column'],
    ['Django', 'shop/migrations/0002_x.py', "        migrations.DeleteModel(name='User'),", 'Django DeleteModel'],
    ['Django', 'shop/migrations/0002_x.py', '        migrations.RemoveField(', 'Django RemoveField'],
  ])('%s: %s "%s" is found', async (_tool, file, text, label) => {
    expect(await noteOf(file, ['', text])).toBe(`migration-safety: 1 destructive: ${file}:2 ${label}`);
  });

  it('a DELETE without WHERE is found, one with a WHERE on the same or a later line is not', async () => {
    const f = 'db/migrations/1.sql';
    expect(await noteOf(f, ['DELETE FROM users;', 'UPDATE a SET b = 1 WHERE c = 2;'])).toContain(`1 destructive: ${f}:1 DELETE without WHERE`);
    expect(await noteOf(f, ['DELETE FROM users -- WHERE id = 1', ';'])).toContain(`${f}:1 DELETE without WHERE`);
    expect(await noteOf(f, ['DELETE FROM users'])).toContain(`${f}:1 DELETE without WHERE`);
    expect(await noteOf(f, ['DELETE FROM users WHERE id = 1;'])).toMatch(/nothing found/);
    expect(await noteOf(f, ['delete from users', '-- old ones; only', 'where id < 10;'])).toMatch(/nothing found/);
    expect(await noteOf(f, ['DELETE FROM a WHERE id = 1; DELETE FROM b;'])).toContain(`${f}:1 DELETE without WHERE`);
    expect(await noteOf(f, ['ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES c ON DELETE CASCADE;'])).toMatch(/nothing found/);
  });

  it('a DELETE in a string of a code migration ends with the string, not at the next statement', async () => {
    const f = 'alembic/versions/1.py';
    expect(await noteOf(f, ['    op.execute("DELETE FROM users")', '    op.execute("UPDATE a SET b = 1 WHERE c = 2")'])).toContain(`${f}:1 DELETE without WHERE`);
    expect(await noteOf(f, ['    op.execute("DELETE FROM users WHERE id = 1")'])).toMatch(/nothing found/);
    expect(await noteOf(f, ['    op.execute("DELETE FROM users "', '               "WHERE id = 1")'])).toMatch(/nothing found/);
    expect(await noteOf(f, ['    op.execute("""', '      DELETE FROM "users"', '      WHERE id = 1', '    """)'])).toMatch(/nothing found/);
    expect(await noteOf('db/migrations/1.js', ["  await knex.raw('DELETE FROM users ' +", "    'WHERE id = 1');"])).toMatch(/nothing found/);
    expect(await noteOf('db/migrations/1.js', ['  await knex.raw(`DELETE FROM users`);'])).toContain('DELETE without WHERE');
  });

  it('DROP CONSTRAINT and other drops that lose no data give no alarm, a dropped column without the word COLUMN does', async () => {
    const f = 'db/migrations/1.sql';
    for (const what of ['CONSTRAINT fk_user', '  CONSTRAINT IF EXISTS fk_user CASCADE', 'INDEX i', 'PRIMARY KEY', 'FOREIGN KEY fk'])
      expect(await noteOf(f, [`ALTER TABLE orders DROP ${what};`]), what).toMatch(/nothing found/);
    expect(await noteOf(f, ['ALTER TABLE orders ALTER COLUMN note DROP NOT NULL;'])).toMatch(/nothing found/);
    expect(await noteOf(f, ['ALTER TABLE orders DROP note;'])).toContain(`${f}:1 ALTER ... DROP`);
    expect(await noteOf(f, ['ALTER TABLE orders DROP CONSTRAINT fk, DROP COLUMN note;'])).toContain(`${f}:1 DROP COLUMN`);
  });

  it('the rollback part of a code migration is not read, and what comes after it is', async () => {
    const knex = ['exports.up = (knex) => knex.schema.createTable("a", () => {});', 'exports.down = function (knex) {', "  return knex.schema.dropTable('a');", '};'];
    expect(await noteOf('migrations/1.js', knex)).toMatch(/nothing found/);
    expect(await noteOf('migrations/1.js', ["exports.down = (knex) => knex.schema.dropTable('a');", "exports.up = (knex) => knex.schema.dropTable('b');"])).toBe('migration-safety: 1 destructive: migrations/1.js:2 Knex dropTable');
    expect(await noteOf('alembic/versions/1.py', ['def downgrade():', '    # back', '', "    op.drop_table('a')", '', 'def upgrade():', "    op.drop_table('b')"])).toBe('migration-safety: 1 destructive: alembic/versions/1.py:7 Alembic drop_table');
    expect(await noteOf('db/migrate/1.rb', ['  def down', '    drop_table :a', '  end', '  def up', '    drop_table :b', '  end'])).toBe('migration-safety: 1 destructive: db/migrate/1.rb:5 Rails drop_table');
  });

  it('only added lines count, also when the lines around them are in the diff', async () => {
    const MS = await load();
    const f = 'alembic/versions/1.py';
    const diff = [`diff --git a/${f} b/${f}`, `--- a/${f}`, `+++ b/${f}`, '@@ -1,4 +1,5 @@', ' def upgrade():', "     op.drop_table('old')", ' def downgrade():', '     pass', "+    op.drop_table('new')"].join('\n');
    expect(MS.answerFor(diff).note).toMatch(/nothing found/);
  });

  it('a migration file that cannot be read is named as not checked, and never stops the merge alone', async () => {
    const MS = await load();
    const binary = ['diff --git a/db/migrations/2.sql b/db/migrations/2.sql', 'new file mode 100644', 'Binary files /dev/null and b/db/migrations/2.sql differ', 'diff --git a/a.png b/a.png', 'Binary files a/a.png and b/a.png differ'].join('\n');
    const alone = MS.answerFor(binary, { block: true });
    expect(alone.note).toMatch(/^migration-safety: not checked \(no readable text\): db\/migrations\/2\.sql\. /);
    expect(alone.note).not.toContain('a.png');
    const both = MS.answerFor(`${binary}\n${added('db/migrations/3.sql', ['DROP TABLE a;'])}`, { block: true });
    expect(both.block).toContain('not checked (no readable text): db/migrations/2.sql');
    expect(both.block).toContain('db/migrations/3.sql:1 DROP TABLE');
  });

  it('with nothing found the note names the formats it can read', async () => {
    const note = await noteOf('db/migrations/1.sql', ['CREATE TABLE a (id int);']);
    for (const word of ['SQL', 'Knex', 'Rails', 'Alembic', 'Django']) expect(note).toContain(word);
    expect(note.length).toBeLessThan(300);
  });

  it('run: a git error, a "-" ref and bad input are notes, also with --block', async () => {
    const MS = await load();
    const input = (branch: string) => JSON.stringify({ projectRoot: '/p', baseBranch: 'main', task: { branch } });
    const fails = () => {
      throw new Error('bad revision\nmore');
    };
    expect(MS.run({ input: input('queue/A'), block: true, git: fails })).toEqual({ note: 'migration-safety: nothing checked: could not read the diff (bad revision)' });
    expect(MS.run({ input: input('-x'), block: true, git: fails })).toEqual({ note: expect.stringMatching(/no usable branch/) });
    expect(MS.run({ input: 'no json', git: fails })).toEqual({ note: expect.stringMatching(/not one JSON object/) });
    const ok = MS.run({ input: input('queue/A'), block: true, git: () => added('db/migrations/3.sql', ['DROP TABLE a;']) });
    expect(ok.block).toContain('db/migrations/3.sql:1 DROP TABLE');
  });
});

describe('bundle-size', () => {
  const load = () => import(`${EX}/bundle-size.mjs`);
  const MB = 1024 * 1024;
  /** What git ls-tree -r -l -z prints for these files. */
  const rows = (files: Record<string, number>) => Object.entries(files).map(([name, size]) => `100644 blob abc123 ${String(size).padStart(7)}\t${name}\0`).join('');
  /** A main folder with an old build of 1 MB, a worktree of queue/A-1, and git where only `committed` ("<rev>:<file>") is in a commit. */
  function setup({ committed = {} as Record<string, number>, listing = null as string | null } = {}) {
    const root = tempDir();
    const tree = tempDir();
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'index.js'), 'x'.repeat(MB));
    const git = (args: string[]) => {
      if (args[0] === 'worktree') return listing ?? `worktree ${root}\nHEAD 1\nbranch refs/heads/main\n\nworktree ${tree}\nHEAD 2\nbranch refs/heads/queue/A-1\n`;
      if (args[0] === 'rev-parse') return 'tip\n';
      if (args[0] === 'merge-base') return 'abc\n';
      const [rev, , under = ''] = args.slice(args.indexOf('--full-tree') + 1);
      const at = Object.entries(committed).filter(([k]) => k.startsWith(`${rev}:`)).map(([k, n]) => [k.slice(rev.length + 1), n] as const);
      return rows(Object.fromEntries(at.filter(([f]) => !under || f === under || f.startsWith(`${under}/`))));
    };
    const input = JSON.stringify({ projectRoot: root, baseBranch: 'main', task: { branch: 'queue/A-1' } });
    const jobs: Any[] = [];
    /** build: what the stand-in for the builds answers. */
    const run = async (env = {}, build: Any = null) => {
      const exec = async (job: Any, runEnv: Any) => {
        jobs.push({ job, env: runEnv });
        temps.push(job.temp);
        return build;
      };
      return (await load()).run({ input, block: true, env, git, exec });
    };
    const build = (bytes: number) => {
      fs.mkdirSync(path.join(tree, 'dist'));
      fs.writeFileSync(path.join(tree, 'dist', 'index.js'), 'x'.repeat(bytes));
    };
    return { root, tree, run, build, jobs };
  }

  it('an ignored dist folder: the file in the worktree of the task is measured, not the one in the main folder', async () => {
    const s = setup();
    s.build(2048);
    expect(await s.run()).toEqual({ note: 'bundle-size: dist/index.js is 2.0 KB, within the limit. Only the limit was checked: the bundle is not committed, and BUNDLE_BUILD is not set' });
  });

  const notBuilt = { note: "bundle-size: not built: no dist/index.js in the task's worktree, so nothing checked. Set BUNDLE_BUILD to the command that builds it" };
  it('no built file in the worktree: "not built", no size, and the old build in the main folder is never used', async () => {
    const s = setup();
    expect(await s.run()).toEqual(notBuilt);
    expect(notBuilt.note).not.toMatch(/\d/);
    fs.mkdirSync(path.join(s.tree, 'dist', 'index.js'), { recursive: true }); // a folder is no bundle
    expect(await s.run()).toEqual(notBuilt);
  });

  it('the worktree is gone (from the disk, or from the list): "not built", and the merge goes on', async () => {
    const s = setup();
    fs.rmSync(s.tree, { recursive: true });
    expect(await s.run()).toEqual(notBuilt);
    expect(await setup({ listing: 'worktree /p\nHEAD 1\nbranch refs/heads/main\n' }).run()).toEqual(notBuilt);
  });

  it('a path or a linked folder that leads out of the worktree is not measured', async () => {
    const s = setup();
    for (const p of [path.join(s.root, 'dist', 'index.js'), `../${path.basename(s.root)}/dist/index.js`]) {
      const r = await s.run({ BUNDLE_PATH: p });
      expect(r).toEqual({ note: 'bundle-size: nothing checked: BUNDLE_PATH must be a path inside the project' });
    }
    fs.symlinkSync(path.join(s.root, 'dist'), path.join(s.tree, 'dist'), 'junction');
    expect(await s.run()).toEqual(notBuilt);
  });

  it('a committed bundle is measured from the commit, and git failing on the worktree list is said', async () => {
    const s = setup({ committed: { 'queue/A-1:dist/index.js': 300 * 1024 } });
    s.build(2048);
    expect((await s.run()).block).toMatch(/300\.0 KB is over the limit/);
    const BS = await load();
    const git = () => {
      throw new Error('no git');
    };
    const input = JSON.stringify({ projectRoot: s.root, baseBranch: 'main', task: { branch: 'queue/A-1' } });
    expect(BS.run({ input, block: true, env: {}, git })).toEqual({ note: 'bundle-size: nothing checked: git could not read the files of the branches' });
    const noList = (args: string[]) => (args[0] === 'worktree' ? git() : '');
    expect(BS.run({ input, block: true, env: {}, git: noList })).toEqual({ note: 'bundle-size: nothing checked: git could not list the worktrees' });
  });

  it('a folder and a pattern: the sizes are added up, in the commits and in the worktree, and the files that grew most are named', async () => {
    const files = { 'dist/assets/index-DiwrgTd1.js': 60 * 1024, 'dist/app.css': 30 * 1024, 'dist/app.js.map': 90 * 1024 };
    const before = { 'dist/assets/index-AbCdEfG2.js': 40 * 1024, 'dist/app.css': 28 * 1024, 'dist/app.js.map': 90 * 1024, 'src/x.js': 1 };
    const at = (rev: string, list: Record<string, number>) => Object.fromEntries(Object.entries(list).map(([f, n]) => [`${rev}:${f}`, n]));
    const s = setup({ committed: { ...at('queue/A-1', files), ...at('main', before) } });
    const env = { BUNDLE_MAX_KB: '170', BUNDLE_MAX_GROWTH_PCT: '10' };
    const grew = 'Grew most: assets/index-*.js +20.0 KB, app.css +2.0 KB';
    for (const dist of ['dist', './dist/', 'dist\\'])
      expect(await s.run({ ...env, BUNDLE_PATH: dist }), dist).toEqual({ block: `bundle-size: dist: 180.0 KB is over the limit of 170 KB; it grew 13.9% (158.0 KB to 180.0 KB), more than 10%. ${grew}` });
    expect((await s.run({ ...env, BUNDLE_PATH: 'dist/**/*.js' })).block).toMatch(/^bundle-size: dist\/\*\*\/\*\.js: it grew 50\.0% \(40\.0 KB to 60\.0 KB\)/);
    expect(await s.run({ ...env, BUNDLE_PATH: 'dist/*.css' })).toEqual({ note: 'bundle-size: dist/*.css is 30.0 KB, within the limits' });
    // The same in the worktree. What is installed, and what a link leads to, is not the bundle.
    const w = setup();
    for (const f of ['dist/a.js', 'dist/deep/b.js', 'dist/c.css', 'node_modules/x/dist/y.js']) {
      fs.mkdirSync(path.dirname(path.join(w.tree, f)), { recursive: true });
      fs.writeFileSync(path.join(w.tree, f), 'x'.repeat(1024));
    }
    fs.symlinkSync(path.join(w.root, 'dist'), path.join(w.tree, 'dist', 'linked'), 'junction');
    const sizes: string[] = [];
    for (const p of ['dist', 'dist/*.js', 'dist/**/*.js', '**/*.js', 'dist/*.txt']) sizes.push(/ is ([\d.]+) KB,|not built/.exec((await w.run({ BUNDLE_PATH: p })).note)?.[1] ?? 'not built');
    expect(sizes).toEqual(['3.0', '1.0', '2.0', '2.0', 'not built']);
  });

  it('a committed dist/.gitkeep alone is no bundle: the one built in the worktree is measured', async () => { const s = setup({ committed: { 'queue/A-1:dist/.gitkeep': 0 } }); expect((await s.run({ BUNDLE_PATH: 'dist' })).note).toMatch(/not built/); s.build(900 * 1024); expect((await s.run({ BUNDLE_PATH: 'dist' })).block).toMatch(/900\.0 KB is over the limit/); });
  it('a committed dist/.gitignore alone is no bundle either, on the branch or on the base; a dotfile BUNDLE_PATH names is one', async () => {
    const s = setup({ committed: { 'queue/A-1:dist/.gitignore': 15, 'main:dist/.gitignore': 15 } });
    s.build(900 * 1024);
    expect((await s.run({ BUNDLE_PATH: 'dist' })).block).toBe('bundle-size: dist: 900.0 KB is over the limit of 250 KB. Only the limit was checked: the bundle is not committed, and BUNDLE_BUILD is not set');
    const named = setup({ committed: { 'queue/A-1:.bundle.js': 300 * 1024 } });
    expect((await named.run({ BUNDLE_PATH: '.bundle.js' })).block).toMatch(/300\.0 KB is over the limit/);
  });
  it('nothing is built without BUNDLE_BUILD', async () => {
    const s = setup();
    s.build(2048);
    await s.run();
    await s.run({ BUNDLE_BUILD: '  ' });
    expect(s.jobs).toEqual([]);
  });

  it('with BUNDLE_BUILD a committed file is never taken for the whole bundle: it is built, also without a worktree of the task', async () => {
    const s = setup({ committed: { 'queue/A-1:dist/.gitkeep': 0, 'main:dist/.gitkeep': 0 }, listing: 'worktree /p\nHEAD 1\nbranch refs/heads/main\n' });
    const built = { after: { files: [['dist/.gitkeep', 0], ['dist/a.js', 300 * 1024]] }, before: { files: [['dist/.gitkeep', 0], ['dist/a.js', 290 * 1024]] } };
    expect(await s.run({ BUNDLE_BUILD: 'npm run build', BUNDLE_PATH: 'dist' }, built)).toEqual({ block: 'bundle-size: dist: 300.0 KB is over the limit of 250 KB. Grew most: a.js +10.0 KB' });
    expect(s.jobs).toHaveLength(1);
  });

  it('BUNDLE_BUILD: both sides are built, in a cleaned environment, and the growth is checked', async () => {
    const s = setup();
    const env = { BUNDLE_BUILD: 'npm run build', PATH: '/bin', GITHUB_TOKEN: 'fake-1', QUEUE_TIME_LOG: 'x', GIT_DIR: '/x' };
    const r = await s.run(env, { after: { files: [['dist/index.js', 60 * 1024]] }, before: { files: [['dist/index.js', 40 * 1024]] } });
    expect(r).toEqual({ block: 'bundle-size: dist/index.js: it grew 50.0% (40.0 KB to 60.0 KB), more than 10%' });
    const [{ job, env: got }] = s.jobs;
    expect(job).toMatchObject({ root: s.root, shas: { after: 'tip', before: 'abc' }, build: 'npm run build', limitMs: 300_000 });
    expect(got).toMatchObject({ PATH: '/bin' });
    for (const name of ['GITHUB_TOKEN', 'QUEUE_TIME_LOG', 'GIT_DIR']) expect(got, name).not.toHaveProperty(name);
    expect(fs.existsSync(job.temp)).toBe(false);
  });

  it('a build that fails, takes too long or writes something else is a note with --block too, and what is left is named first', async () => {
    const run = async (r: Any) => await setup().run({ BUNDLE_BUILD: 'npm run build' }, r);
    const files = [['dist/index.js', 1024]];
    expect(await run({ after: { failed: 'ended with exit 1: boom' } })).toEqual({ note: 'bundle-size: not built, so nothing checked: BUNDLE_BUILD ended with exit 1: boom' });
    expect(await run({ timedOut: true })).toEqual({ note: 'bundle-size: not built, so nothing checked: BUNDLE_BUILD was stopped after 300 s with everything it started' });
    expect((await run({ after: { files: [] } })).note).toBe('bundle-size: nothing checked: BUNDLE_BUILD ran, but there is no dist/index.js after it. Does BUNDLE_PATH name what it writes?');
    expect(await run({ after: { files }, before: { failed: 'ended with exit 2: old' } })).toEqual({ note: 'bundle-size: dist/index.js is 1.0 KB, within the limit. Only the limit was checked: the build of the base commit ended with exit 2: old' });
    expect((await run({ after: { files }, timedOut: true })).note).toMatch(/Only the limit was checked: the build of the base commit was stopped after 300 s/);
    expect((await run({ after: { files: [['dist/index.js', MB]] }, before: { files: [] }, alive: [7], left: [{ tree: '/t/base', links: [] }] })).block).toBe(
      'bundle-size: end process 7 yourself, it could not be stopped. could not remove /t/base: run git worktree remove --force on it. dist/index.js: 1024.0 KB is over the limit of 250 KB. Only the limit was checked: the build of the base commit gave no such bundle',
    );
  });

  it('the parts it shares with page-shots are the same text, and it drops what lib/gateEnv.js drops', async () => {
    const samples = path.resolve(__dirname, EX);
    const text = (name: string) => fs.readFileSync(path.join(samples, name), 'utf8').replace(/\r\n/g, '\n');
    const part = (name: string, from: string, to: string) => {
      const [a, b] = [text(name).indexOf(from), text(name).indexOf(to)];
      expect(a > 0 && b > a, `${name}: ${from}`).toBe(true);
      return text(name).slice(a, b).trimEnd();
    };
    for (const [from, to] of [['/** Never dropped', '/** The environment the'], ['/** Every process below pid', 'const wait ='], ['/** Is this path in the worktree itself', '/** The guard: ']])
      expect(part('bundle-size.mjs', from, to), from).toBe(part('page-shots.mjs', from, to));
    const GV = require(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib/gateEnv.js'));
    const env = Object.fromEntries([...GV.KEEP, ...GV.SECRET_NAMES, 'PLAIN'].map((n: string) => [n, 'v']));
    expect((await load()).testEnv(env, tempDir())).toEqual(GV.gateEnv(env).env);
  });
});

describe('notify-sound', () => {
  it('says "played" only when the command played, and never that a bell rang', async () => {
    const NS = await import(`${EX}/notify-sound.mjs`);
    const say = (o: Any) => {
      const lines: string[] = [];
      expect(NS.main({ input: JSON.stringify({ event: 'queue.idle' }), platform: 'linux', bell: () => {}, out: (l: string) => lines.push(l), ...o })).toBe(0);
      return JSON.parse(lines[0]).note;
    };
    expect(say({ run: () => true })).toBe('notify-sound: played (queue.idle)');
    const silent = [
      say({ run: () => false }),
      say({ platform: 'aix', run: () => expect.unreachable() }),
      say({ input: JSON.stringify({ event: 'after.merge' }), run: () => expect.unreachable() }),
      say({ input: 'x', run: () => expect.unreachable() }),
    ];
    for (const note of silent) {
      expect(note).toMatch(/^notify-sound: no sound played: /);
      expect(note).not.toMatch(/bell|rang/);
    }
  });
});

describe('bootstrap-codegen', () => {
  it('a Drizzle project gets no new migration file: drizzle-kit is never run', async () => {
    const BC = await import(`${EX}/bootstrap-codegen.mjs`);
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { 'drizzle-orm': '1' }, devDependencies: { 'drizzle-kit': '1' } }));
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "packages": { "node_modules/drizzle-kit": {} } }');
    const ran: string[][] = [];
    const lines: string[] = [];
    const main = () => BC.main({ cwd: root, run: (cmd: string[]) => (ran.push(cmd), 0), out: (l: string) => lines.push(l) });
    expect(main()).toBe(0);
    expect(ran).toEqual([]);
    expect(JSON.parse(lines[0]).note).toMatch(/nothing run/);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { 'drizzle-kit': '1', prisma: '5' } }));
    expect(main()).toBe(0);
    expect(ran).toEqual([['npx', '--no', 'prisma', 'generate']]);
  });
});
