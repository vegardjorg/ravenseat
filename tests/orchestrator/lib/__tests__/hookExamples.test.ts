// =============================================================
// hookExamples.test.ts: the local sample user hooks in plugin/docs/queue/hooks-examples/, among them: never a Prisma client
// in a node_modules that another worktree uses. Unit level: no child process, no network.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EX = '../../../../plugin/docs/queue/hooks-examples';

/** The diff git gives for a new file with these lines. */
const newFile = (file: string, lines: string[]) =>
  [`diff --git a/${file} b/${file}`, '--- /dev/null', `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
/** A temp folder with these files (path -> text, or an object that becomes JSON). */
function folder(files: Record<string, unknown> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hook-examples-')));
  temps.push(root);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return root;
}

describe('the local samples (PLUG-SMALL-1)', () => {
  const mark = (c: string) => c.repeat(7);

  it.each([
    ['a.css', [`${mark('<')} HEAD`, 'x', mark('|'), mark('='), `${mark('>')} queue/A`], ['1 conflict mark', '3 conflict mark', '5 conflict mark']],
    ['a.py', ['    breakpoint()', 'import pdb; pdb.set_trace()', 'def breakpoint():', 'self.breakpoint()'], ['1 breakpoint()', '2 pdb.set_trace']],
    ['a.php', ['var_dump($x);', 'dd($user);', '$query->dd();', 'add($x); odd(1);', 'function dd($x) {'], ['1 var_dump(', '2 dd(', '3 dd(']],
    ['a.rb', ['  binding.pry', 'byebug', 'x = 1; byebug if y', "require 'byebug'", '# the byebug gem'], ['1 binding.pry', '2 byebug', '3 byebug']],
    ['notes.md', ['Heading', mark('='), 'Call breakpoint() or dd().'], []],
  ])('diff-hygiene: %s', async (file, lines, want) => {
    const DH = await import(`${EX}/diff-hygiene.mjs`);
    const { note } = DH.answerFor(newFile(file, lines));
    expect(note).toBe(want.length ? `diff-hygiene: ${want.length} found: ${want.map((w) => `${file}:${w}`).join(', ')}` : 'diff-hygiene: nothing found in the added lines');
  });

  it('diff-hygiene: DIFF_HYGIENE_IGNORE leaves out files and folders, says how many, and nothing else', async () => {
    const DH = await import(`${EX}/diff-hygiene.mjs`);
    const files = ['docs/git.md', 'docs-old/a.md', 'examples/a/b.js', 'src/x.gen.js', 'src/deep/fixtures/a.js', 'src/a.js'];
    const diff = files.map((f) => newFile(f, ['DO NOT MERGE'])).join('\n');
    const named = (ignore: string) => files.filter((f) => DH.answerFor(diff, { block: true, ignore }).block.includes(`${f}:1`));
    expect(named('')).toEqual(files);
    expect(named(' ./docs/ , examples,src/*.gen.js,**/fixtures/**,')).toEqual(['docs-old/a.md', 'src/a.js']);
    expect(named('src\\a.js,a.md,(,src/x?gen.js')).toEqual(files.slice(0, 5));
    expect(DH.answerFor(newFile('docs/git.md', ['DO NOT MERGE']), { block: true, ignore: 'docs' })).toEqual({ note: 'diff-hygiene: nothing found in the added lines (1 file(s) left out by DIFF_HYGIENE_IGNORE)' });
  });

  it('migration-safety: Laravel drops and renames on the way forward, not in down()', async () => {
    const MS = await import(`${EX}/migration-safety.mjs`);
    const file = 'database/migrations/2026_01_01_x.php';
    const up = ['    public function up(): void', '    {', "        Schema::dropIfExists('a');", "            $table->dropColumn('b');", "            $table->renameColumn('c', 'd');", '    }'];
    const down = ['    public function down(): void', '    {', "        Schema::dropIfExists('e');", '    }'];
    expect(MS.answerFor(newFile(file, [...up, ...down])).note).toBe(`migration-safety: 3 destructive: ${file}:3 Laravel dropIfExists, ${file}:4 Laravel dropColumn, ${file}:5 Laravel renameColumn`);
    expect(MS.answerFor(newFile('app/Models/A.php', up)).note).toMatch(/nothing found.*Laravel/);
  });

  it('commitlint: the block text has the short ids and never a subject', async () => {
    const CL = await import(`${EX}/commitlint.mjs`);
    const input = JSON.stringify({ projectRoot: '/p', baseBranch: 'main', task: { branch: 'queue/A' } });
    const git = () => 'a1b2c3d Update stuff\nb2c3d4e feat: ok\nc3d4e5f more "text"\n';
    const { block } = CL.run({ input, block: true, git });
    expect(block).toMatch(/^commitlint: 2 subject\(s\).*: a1b2c3d, c3d4e5f; see git log on the branch$/);
    expect(block).not.toMatch(/Update|more/);
    expect(CL.run({ input, git }).note).toMatch(/: a1b2c3d "Update stuff", c3d4e5f "more \\"text\\""$/);
  });

  it('direnv-allow: an .envrc in the main folder only names worktree.copyFiles', async () => {
    const DA = await import(`${EX}/direnv-allow.mjs`);
    const note = (main: string) => {
      const out: string[] = [];
      DA.main({ input: JSON.stringify({ projectRoot: main }), cwd: folder(), run: () => 0, out: (l: string) => out.push(l) });
      return JSON.parse(out[0]).note;
    };
    expect(note(folder({ '.envrc': 'export A=1\n' }))).toMatch(/worktree\.copyFiles/);
    expect(note(folder())).toBe('direnv-allow: no .envrc in the new worktree; nothing run');
  });
});

describe('bootstrap-codegen (PLUG-SMALL-1)', () => {
  type Ran = number | { code: number; error?: string };
  async function boot(cwd: string, answer: (cmd: string) => Ran = () => 0) {
    const BC = await import(`${EX}/bootstrap-codegen.mjs`);
    const ran: string[] = [];
    const out: string[] = [];
    const code = BC.main({ cwd, run: (cmd: string[]) => (ran.push(cmd.join(' ')), answer(cmd.join(' '))), out: (l: string) => out.push(l) });
    return { code, ran, note: JSON.parse(out[0]).note as string };
  }
  const PRISMA = { devDependencies: { prisma: '6' } };
  const schema = (output = '') => `generator client {\n  provider = "prisma-client-js"\n${output}}\n`;
  /** A worktree whose node_modules is a link to the one of the main folder, as prepare-track makes it. */
  function linked(files: Record<string, unknown>) {
    const main = folder({ 'node_modules/@prisma/client/package.json': {} });
    const tree = folder(files);
    fs.symlinkSync(path.join(main, 'node_modules'), path.join(tree, 'node_modules'), 'junction');
    return tree;
  }

  it.each([
    ['package-lock.json', 'npx --no prisma generate', 'npm run codegen'],
    ['pnpm-lock.yaml', 'pnpm --config.verify-deps-before-run=false exec prisma generate', 'pnpm --config.verify-deps-before-run=false run codegen'],
    ['yarn.lock', 'yarn run prisma generate', 'yarn run codegen'],
    ['bun.lock', 'bun run prisma generate', 'bun run codegen'],
  ])('%s: the tool and the script run with its package manager', async (lock, tool, script) => {
    const cwd = folder({ 'package.json': { ...PRISMA, scripts: { codegen: 'orval' } }, [lock]: '' });
    expect((await boot(cwd)).ran).toEqual([tool, script]);
  });

  it('runs the scripts codegen and generate once each', async () => {
    const run = async (scripts: object, more = {}) => (await boot(folder({ 'package.json': { scripts, ...more } }))).ran;
    expect(await run({ codegen: 'orval', generate: 'buf generate', 'generate:x': 'y' })).toEqual(['npm run codegen', 'npm run generate']);
    expect(await run({ codegen: 'orval --config ./orval.config.ts', generate: 'npm run codegen && buf generate' })).toEqual(['npm run generate']);
    expect(await run({ codegen: 'orval', generate: 'npm run codegen && node gen.mjs' })).toEqual(['npm run codegen']);
    expect(await run({ generate: 'prisma generate --no-hints' }, PRISMA)).toEqual(['npm run generate']);
    expect(await run({ 'openapi:gen': 'openapi-typescript https://a.example/v1.yaml --output=src/api.d.ts', pregenerate: 'orval', generate: 'tsr generate' })).toEqual(['npm run openapi:gen', 'npm run generate']);
  });

  it.each(['openapi:gen', 'codegen', 'generate'])('the script %s is not run unless every command in it is a known generator', async (name) => {
    const texts = [
      './scripts/generate.sh', 'python gen.py', 'gulp codegen', 'wireit', 'turbo run codegen', 'node gen.mjs', 'npx orval', '',
      'prisma db push', 'prisma generate && prisma db push', 'prisma migrate dev', 'drizzle-kit generate', 'npm run db', 'npm run missing', 'npm run toString', `npm run ${name}`,
      'orval | sh', 'orval & x', 'orval; x', 'orval\nx', 'orval $(x)', 'orval > a', 'graphql-codegen --watch', 'prisma generate --schema=b.prisma',
      'openapi-typescript a.yaml -o node_modules/a.d.ts', 'openapi-typescript a.yaml --output=../a.d.ts', 'openapi-typescript a.yaml -o /a.d.ts', 'openapi-typescript a.yaml -o C:/a.d.ts',
    ];
    for (const text of texts) {
      const r = await boot(folder({ 'package.json': { scripts: { [name]: text, db: 'prisma db push' } } }));
      expect(r, text).toEqual({ code: 0, ran: [], note: `bootstrap-codegen: not run: npm run ${name} (not only known generators: see GENERATORS in this hook's file)` });
    }
    for (const at of ['pre', 'post']) expect((await boot(folder({ 'package.json': { scripts: { [name]: 'orval', [`${at}${name}`]: 'prisma db push' } } }))).ran, at).toEqual([]);
  });

  it.each([
    ['yarn.lock', []],
    ['bun.lock', []],
    ['package-lock.json', ['npx --no prisma generate']],
    ['pnpm-lock.yaml', ['pnpm --config.verify-deps-before-run=false exec prisma generate']],
  ])('%s: a script named as the tool is never run in its place', async (lock, ran) => {
    for (const name of ['prisma', 'preprisma', 'postprisma']) {
      const r = await boot(folder({ 'package.json': { ...PRISMA, scripts: { [name]: 'prisma db push' } }, [lock]: '' }));
      expect(r.ran, name).toEqual(ran);
      if (!ran.length) expect(r.note).toBe('bootstrap-codegen: not run: prisma generate (package.json has a script of that name, which would run too)');
    }
  });

  it('a failed step has its last error line in the note', async () => {
    const { lastError } = await import(`${EX}/bootstrap-codegen.mjs`);
    const error = lastError('\u001b[31mError: P1012\u001b[39m\nurl postgres://me:pw-1@db/x?key=k1 is wrong\n\nnpm error code 1\n', 'other');
    expect(error).toBe('url postgres://db/x is wrong');
    for (const s of ['a.example/b?email=x@y.example&token=z-1', 'me:z-1/q@db/x', 'me:z-1?q@db/x']) expect(lastError(`url postgres://${s} is wrong`), s).toBe('url postgres://[hidden] is wrong');
    const r = await boot(folder({ 'package.json': PRISMA }), () => ({ code: 1, error }));
    expect(r).toMatchObject({ code: 1, note: `bootstrap-codegen: failed: prisma generate (exit 1: ${error})` });
  });

  it('a shared node_modules: Prisma is not run there, by itself or by a script, and the rest is', async () => {
    const scripts = { 'openapi:gen': 'orval', codegen: './scripts/generate.sh', generate: 'npm run openapi:gen && npm run db:gen', 'db:gen': 'prisma generate' };
    const r = await boot(linked({ 'package.json': { ...PRISMA, scripts }, 'prisma/schema.prisma': schema() }));
    expect(r).toMatchObject({ code: 0, ran: ['npm run openapi:gen'] });
    expect(r.note).toMatch(/ran npm run openapi:gen; not run: prisma generate, npm run generate \(.*node_modules.*output folder\); not run: npm run codegen \(not only known generators/);
    // What Ravenseat shows of a note (NOTE_MAX in lib/userHooks.js).
    expect(r.note.length).toBeLessThanOrEqual(300);
  });

  it.each([
    ['an output in the project', { 'prisma/schema.prisma': schema('  output = "../src/generated"\n') }, true],
    ['an output in the linked node_modules', { 'prisma/schema.prisma': schema('  output = "../node_modules/.prisma/client"\n') }, false],
    ['a second generator without one', { 'prisma/schema.prisma': `${schema('  output = "../src/generated"\n')}${schema()}` }, false],
    ['an output in a comment', { 'prisma/schema.prisma': schema('  // output = "../src/generated"\n') }, false],
    ['a schema folder', { 'prisma/schema/main.prisma': schema('  output = "../../src/generated"\n') }, true],
    ['a schema that prisma.config.ts names', { 'prisma.config.ts': "export default { schema: 'db/a.prisma' }", 'db/a.prisma': schema('  output = "./out"\n'), 'prisma/schema.prisma': schema() }, true],
    ['a schema that cannot be told', { 'prisma.config.ts': 'export default { schema: where() }', 'prisma/schema.prisma': schema('  output = "../src/generated"\n') }, false],
    ['no schema', {}, false],
  ])('a shared node_modules and %s', async (_name, files, runs) => {
    expect((await boot(linked({ 'package.json': PRISMA, ...files }))).ran).toEqual(runs ? ['npx --no prisma generate'] : []);
  });

  it('a worktree in the main folder without a node_modules of its own shares the one above; one of its own is not shared', async () => {
    const main = folder({ 'node_modules/@prisma/client/package.json': {}, 'wt/a/package.json': PRISMA, 'wt/b/package.json': PRISMA, 'wt/b/node_modules/@prisma/client/package.json': {} });
    expect((await boot(path.join(main, 'wt', 'a'))).ran).toEqual([]);
    expect((await boot(path.join(main, 'wt', 'b'))).ran).toEqual(['npx --no prisma generate']);
  });
});

describe('the sample specifics', () => {
  // FIX-REVIEW-1812C-1: run() says it never throws; a payload with an odd type killed the hook with no output.
  it('auto-approve-rules: a projectRoot or class of the wrong type is a note and no approval, never a throw', async () => {
    const A = await import(`${EX}/auto-approve-rules.mjs`);
    const task = { class: 'K', branch: 'queue/A', files: ['docs/a.md'] };
    const git = () => '1\t1\tdocs/a.md\n';
    for (const e of [
      { projectRoot: 42, baseBranch: 'main', task },
      { projectRoot: { a: 1 }, baseBranch: 'main', task },
      { baseBranch: 'main', task: { ...task, class: { toString: 1, valueOf: 1 } } },
    ]) {
      const r = A.run({ input: JSON.stringify(e), git, env: {} });
      expect(r.approve).toBeUndefined();
      expect(r.note).toBe('auto-approve-rules: the payload could not be checked, not approved');
    }
  });
});
