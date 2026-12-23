// =============================================================
// pageShotsSample.test.ts: the sample plugin/docs/queue/hooks-examples/page-shots.mjs (PLUGIN-SHOTS-1).
//
// Locks: (1) it is in the catalog and off until enable; (2) a task without UI changes starts nothing; (3) what is missing
// (its settings, Playwright, a browser, a worktree, a report folder) is a note, never a block; (4) the pictures land in the
// task's report folder, named by page, width and side, and the note says where and which before picture is missing;
// (5) an app that does not start is a note; (6) the app gets the environment of a gate command.
// No process starts here: the run is a stand-in. The real run, and that a stopped one leaves no process and no worktree, are
// in hookMergeSpawn.test.ts (E2E).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const HC = require(path.join(LIB, 'hookCatalog.js'));
const GV = require(path.join(LIB, 'gateEnv.js'));
const PS = await import('../../../../plugin/docs/queue/hooks-examples/page-shots.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
function folder(files: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ps-')));
  temps.push(dir);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const CLI = 'node_modules/@playwright/test/cli.js';
const SET = { PAGE_SHOTS_PAGES: 'http://localhost:4173/ http://localhost:4173/cart', PAGE_SHOTS_START: 'npm run dev' };
const fails = () => {
  throw new Error('git failed');
};

/** A project with a queue that knows the task's scratchpad, and a worktree of the task with Playwright. */
function place({ task = {} as Any, config = '{}', tree = { [CLI]: '' } as Record<string, string> } = {}) {
  const scratch = folder();
  const root = folder({
    'queue.config.json': config,
    'scripts/.queue/queue.json': JSON.stringify({ tasks: [{ id: 'A-1', scratchpad: scratch, ...task }] }),
  });
  return { root, scratch, dir: folder(tree) };
}
/** The hook with a stand-in for git and for the run. shots: per side, [slug, width, what it answered]. */
async function hook(p: { root: string; dir: string }, { files = ['src/cart.css'], env = SET as Any, sides = {} as Any, result = {}, git = null as Any, branch = 'queue/A-1' } = {}) {
  const jobs: Any[] = [];
  const exec = async (job: Any, runEnv: Any) => {
    jobs.push({ job, env: runEnv });
    temps.push(job.temp); // kept by the hook when a worktree could not be removed
    const all: Any = {};
    for (const side of ['after', 'before']) {
      all[side] = sides[side] ?? { shots: job.widths.flatMap((width: number) => job.pages.map((g: Any) => ({ page: g.path, width, file: `${g.slug}-${width}-${side}.png` }))) };
      for (const s of all[side].shots ?? []) if (s.file) fs.writeFileSync(path.join(job.temp, s.file), side);
    }
    return { ...all, ...result };
  };
  const listing = `worktree ${p.root}\nHEAD 1\nbranch refs/heads/main\n\nworktree ${p.dir}\nHEAD 2\nbranch refs/heads/queue/A-1\n`;
  const plain = (args: string[]) => (args[0] === 'worktree' ? listing : args[0] === 'merge-base' ? 'aaa\n' : 'bbb\n');
  const payload = { schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: p.root, baseBranch: 'main', task: { id: 'A-1', branch, files } };
  const answer = await PS.run({ input: JSON.stringify(payload), env, git: git ?? plain, exec });
  expect(Object.keys(answer)).toEqual(['note']); // never a block
  return { note: answer.note as string, jobs };
}

describe('the catalog', () => {
  it('has page-shots, off until enable, and disable takes the entry away', () => {
    const root = folder({ 'queue.config.json': '{}' });
    const o = { root, configFile: path.join(root, 'queue.config.json') };
    const hooks = () => JSON.parse(fs.readFileSync(o.configFile, 'utf8')).hooks ?? {};
    expect(HC.sampleFor('page-shots')).toMatchObject({ event: 'before.merge', blockable: false, wants: [] });
    expect(HC.installedPlugins({ root }).plugins).toEqual([]);
    expect(hooks()).toEqual({});
    expect(HC.enableSample('page-shots', o).code).toBe(0);
    expect(hooks()).toEqual({ 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/page-shots.mjs'], timeoutSec: 600, required: false }] });
    expect(600).toBeGreaterThan(PS.limitFrom({ PAGE_SHOTS_SEC: '9999' }));
    expect(HC.disableSample('page-shots', o).code).toBe(0);
    expect(hooks()).toEqual({});
    expect(HC.enableSample('page-shots', { ...o, block: true }).code).toBe(2);
  });
});

describe('when it runs', () => {
  it('a task without UI changes gives no pictures and starts nothing', async () => {
    const p = place();
    const r = await hook(p, { files: ['src/server.js', 'README.md', 'src/cart.test.tsx'], git: fails });
    expect(r).toEqual({ note: 'page-shots: no pictures: the task changed no UI files', jobs: [] });
    expect(fs.readdirSync(p.scratch)).toEqual([]);
  });

  it('PAGE_SHOTS_FILES sets the UI patterns: a folder, a glob with a path, a name in any folder', async () => {
    const runs = async (patterns: string, file: string) => (await hook(place(), { files: [file], env: { ...SET, PAGE_SHOTS_FILES: patterns } })).jobs.length;
    expect(await runs('web/, *.twig', 'web/a/b.js')).toBe(1);
    expect(await runs('web/, *.twig', 'templates/x.twig')).toBe(1);
    expect(await runs('web/, *.twig', 'other/web/a.css')).toBe(0);
    expect(await runs('src/**/*.js', 'src/a.js')).toBe(1);
    expect(await runs('src/*.js', 'src/a/b.js')).toBe(0);
    expect((await hook(place(), { env: { ...SET, PAGE_SHOTS_FILES: '*.{css,js}' } })).note).toMatch(/PAGE_SHOTS_FILES.*no \{ \}/);
  });

  it('no file list from the merge never reads as "no UI changes"', async () => {
    expect((await hook(place(), { files: [] })).note).toMatch(/the merge named no changed files/);
  });
});

describe('something is missing: a note, and nothing starts', () => {
  const none = async (p: Any, o: Any = {}) => {
    const r = await hook(p, o);
    expect(r.jobs).toEqual([]);
    return r.note;
  };
  it('no Playwright in the project, no worktree, and a git that fails', async () => {
    expect(await none(place({ tree: {} }))).toBe('page-shots: no pictures: Playwright is not installed in this project. Install it with: npm install -D @playwright/test');
    expect(await none(place(), { branch: 'queue/A-10' })).toMatch(/queue\/A-10 has no worktree/);
    expect(await none(place(), { git: fails })).toMatch(/git could not find the worktree or the commits/);
  });

  it('settings that are not there or wrong are named, without the address itself', async () => {
    const env = (more: Any) => ({ env: { ...SET, ...more } });
    expect(await none(place(), { env: {} })).toMatch(/set PAGE_SHOTS_PAGES and PAGE_SHOTS_START/);
    expect(await none(place(), env({ PAGE_SHOTS_START: ' ' }))).toMatch(/set PAGE_SHOTS_START /);
    expect(await none(place(), env({ PAGE_SHOTS_PAGES: 'http://localhost:1/,localhost:3000/secret' }))).toMatch(/address 2 in PAGE_SHOTS_PAGES does not start with http/);
    for (const w of ['wide', '10', '1440 99999']) expect(await none(place(), env({ PAGE_SHOTS_WIDTHS: w })), w).toMatch(/PAGE_SHOTS_WIDTHS takes whole numbers from 200 to 4000/);
  });

  it('a queue that does not know the report folder, or cannot be read', async () => {
    expect(await none(place({ task: { scratchpad: null } }))).toMatch(/the queue has no report folder for A-1/);
    const p = place();
    fs.writeFileSync(path.join(p.root, 'scripts/.queue/queue.json'), '{');
    expect(await none(p)).toMatch(/the queue has no report folder for A-1/);
    const broken = place({ config: '{' });
    expect(await none(broken)).toMatch(/queue\.config\.json cannot be read/);
  });

  it('a payload that is not one', async () => {
    const run = (input: string) => PS.run({ input, env: SET, git: fails, exec: () => expect.unreachable() });
    expect((await run('x')).note).toMatch(/not one JSON object/);
    expect((await run('{}')).note).toMatch(/no branch/);
  });
});

describe('the pictures', () => {
  it('land in the report folder, named by page, width and side, and replace those of an earlier run', async () => {
    const p = place();
    const out = path.join(p.scratch, 'A-1', 'page-shots');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'gone-1440-after.png'), 'old');
    const { note, jobs } = await hook(p, { env: { ...SET, PAGE_SHOTS_WIDTHS: '1440,390' } });
    expect(note).toBe(`page-shots: 8 pictures in ${out}`);
    expect(fs.readdirSync(out).sort()).toEqual(['cart-1440-after.png', 'cart-1440-before.png', 'cart-390-after.png', 'cart-390-before.png', 'home-1440-after.png', 'home-1440-before.png', 'home-390-after.png', 'home-390-before.png']);
    expect(jobs[0].job).toMatchObject({ root: p.root, start: 'npm run dev', shas: { after: 'bbb', before: 'aaa' }, limitMs: 300_000, startMs: 120_000 });
    expect(fs.existsSync(jobs[0].job.temp)).toBe(false);
  });

  it('go to the folder of the newest round that has a report', async () => {
    const p = place();
    for (const [i, name] of ['A-1', 'A-1-r2', 'A-1-r10', 'A-10'].entries()) {
      fs.mkdirSync(path.join(p.scratch, name));
      if (name !== 'A-1-r10') fs.writeFileSync(path.join(p.scratch, name, 'track-result.md'), 'x');
      if (name !== 'A-1-r10') fs.utimesSync(path.join(p.scratch, name, 'track-result.md'), 1000 + i, 1000 + i);
    }
    expect((await hook(p)).note).toContain(path.join(p.scratch, 'A-1-r2', 'page-shots'));
  });

  it('a new page has only the after picture, and the note says so', async () => {
    const before = { shots: [{ page: '/', width: 1440, file: 'home-1440-before.png' }, { page: '/cart', width: 1440, status: 404 }] };
    const p = place();
    const { note } = await hook(p, { sides: { before } });
    expect(note).toMatch(/^page-shots: 3 pictures in .*\. Only an after picture, the page is new: \/cart$/);
    expect(fs.readdirSync(path.join(p.scratch, 'A-1', 'page-shots')).sort()).toEqual(['cart-1440-after.png', 'home-1440-after.png', 'home-1440-before.png']);
  });

  it('a page that answers an error is named with its side, and is not called new', async () => {
    const shots = (status: number) => ({ shots: [{ page: '/cart', width: 1440, status }] });
    const { note } = await hook(place(), { sides: { before: shots(500), after: shots(404) } });
    expect(note).toBe('page-shots: no pictures. After: /cart answers 404. Before: /cart answers 500');
    const thrown = await hook(place(), { sides: { after: { shots: [{ page: '/', width: 1440, error: 'page.goto: Timeout' }] } } });
    expect(thrown.note).toMatch(/After: \/ page\.goto: Timeout/);
  });

  it('two pages never share a name, and a long address is cut', () => {
    const slugs = PS.pagesFrom('http://a:1/x?y=1 http://a:1/X/Y/1 http://a:1/ http://a:1/#/ http://a:1/' + 'long/'.repeat(40)).map((g: Any) => g.slug);
    expect(slugs.slice(0, 4)).toEqual(['x-y-1', 'x-y-1-2', 'home', 'home-2']);
    expect(slugs[4].length).toBeLessThanOrEqual(60);
  });
});

describe('a run that does not get there', () => {
  it('the app does not start in time: a note, and no pictures', async () => {
    const p = place();
    expect((await hook(p, { sides: { after: { down: 'did not answer in 120 s and was stopped' }, before: {} } })).note).toBe('page-shots: no pictures: the app did not answer in 120 s and was stopped');
    expect(fs.existsSync(path.join(p.scratch, 'A-1', 'page-shots'))).toBe(false);
  });

  it('only the base commit does not start: the after pictures, and the note says so', async () => {
    expect((await hook(place(), { sides: { before: { down: 'ended with exit 1: boom' } } })).note).toMatch(/2 pictures in .*\. No before pictures: on the base commit the app ended with exit 1: boom$/);
  });

  it('a missing browser, the time limit, a server that is already there, and what could not be cleaned up', async () => {
    const after = { noBrowser: true };
    expect((await hook(place(), { sides: { after } })).note).toMatch(/browsers of Playwright are not installed\. Run: npx playwright install$/);
    expect((await hook(place(), { result: { timedOut: true }, env: { ...SET, PAGE_SHOTS_SEC: '20' } })).note).toMatch(/no pictures: stopped after 20 s with everything it started\. PAGE_SHOTS_SEC sets the limit \(at most 570\)/);
    expect((await hook(place(), { result: { busy: 'localhost:4173' } })).note).toMatch(/something already answers at localhost:4173/);
    expect((await hook(place(), { result: { error: 'spawn failed' } })).note).toMatch(/could not run: spawn failed/);
    expect((await hook(place(), { result: { left: ['/tmp/x/after'] } })).note).toMatch(/^page-shots: could not remove \/tmp\/x\/after: run git worktree remove --force on it\. 4 pictures in/);
  });
});

describe('the job', () => {
  it('links the shared folders of the worktree and copies the files of worktree.copyFiles, never from outside the project', async () => {
    const config = JSON.stringify({ sharedLinks: ['node_modules', 'web/node_modules', '../up', 'missing'], worktree: { copyFiles: ['.env.local', '../x', '/etc/x', 'gone', '.git/config'] } });
    const p = place({ config, tree: { [CLI]: '', 'web/node_modules/a/x': '' } });
    fs.writeFileSync(path.join(p.root, '.env.local'), 'A=1');
    const { job } = (await hook(p)).jobs[0];
    expect(job.links).toEqual([{ rel: 'node_modules', from: path.join(p.dir, 'node_modules') }, { rel: 'web/node_modules', from: path.join(p.dir, 'web', 'node_modules') }]);
    expect(job.copies).toEqual([{ rel: '.env.local', from: path.join(p.root, '.env.local') }]);
  });

  it('the app gets no secrets and nothing that points to the queue; PAGE_SHOTS_ENV brings back a secret it names', async () => {
    const env = { ...SET, PATH: '/bin', GITHUB_TOKEN: 'fake-1', DB_PASSWORD: 'fake-2', QUEUE_TIME_LOG: 'x', GIT_DIR: '/x', PAGE_SHOTS_ENV: 'db_password,QUEUE_TIME_LOG' };
    const got = (await hook(place(), { env })).jobs[0].env;
    expect(got).toMatchObject({ PATH: '/bin', DB_PASSWORD: 'fake-2', BROWSER: 'none' });
    for (const name of ['GITHUB_TOKEN', 'QUEUE_TIME_LOG', 'GIT_DIR']) expect(got, name).not.toHaveProperty(name);
  });

  it('drops what lib/gateEnv.js drops: the rules are the same text, and give the same environment', () => {
    const rules = (file: string) => {
      const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const [from, to] = [text.indexOf('/** Never dropped'), text.indexOf('\n}\n', text.indexOf('\nfunction dropReason('))];
      expect(from > 0 && to > from, file).toBe(true);
      return text.slice(from, to);
    };
    expect(rules(path.join(HC.SAMPLE_DIR, 'page-shots.mjs'))).toBe(rules(path.join(LIB, 'gateEnv.js')));
    const env = Object.fromEntries([...GV.KEEP, ...GV.SECRET_NAMES, 'PLAIN'].map((n: string) => [n, 'v']));
    expect(PS.testEnv(env, folder())).toEqual(GV.gateEnv(env).env);
  });

  it('a limit that is no number above 0 is the default, and a long one is cut', () => {
    expect(['', 'x', '0', '-5', undefined, '12', '9999'].map((v) => PS.limitFrom({ PAGE_SHOTS_SEC: v }))).toEqual([300, 300, 300, 300, 300, 12, 570]);
  });
});
